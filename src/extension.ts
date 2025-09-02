// src/extension.ts
import * as vscode from 'vscode';
import { callDocSmith } from './llm';
import fg from 'fast-glob';
import { indexFile } from './indexer';

export function activate(context: vscode.ExtensionContext) {
  const cmd = vscode.commands.registerCommand('docsmith.scanProject', async () => {
    // ESM-safe import for p-queue v8+
    const { default: PQueue } = await import('p-queue');

    const ws = vscode.workspace.workspaceFolders?.[0];
    if (!ws) {
      vscode.window.showErrorMessage('Open a folder first.');
      return;
    }

    const cfg = vscode.workspace.getConfiguration();
    const includes = cfg.get<string[]>('docsmith.includes') ?? ['**/*.{ts,tsx,js,jsx}'];
    const excludes = cfg.get<string[]>('docsmith.excludes') ?? ['**/{node_modules,.git,dist,build,coverage,vendor}/**'];
    const maxKB = cfg.get<number>('docsmith.maxFileKB') ?? 300;

    const root = ws.uri.fsPath;
    const files = await fg(includes, { cwd: root, ignore: excludes, onlyFiles: true });

    const queue = new PQueue({ concurrency: 4 });
    const out = vscode.window.createOutputChannel('DocSmith');
    out.show(true);

    const allSymbols: any[] = [];

    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'DocSmith: scanning…', cancellable: true },
      async (_p, token) => {
        for (const rel of files) {
          if (token.isCancellationRequested) break;
          await queue.add(async () => {
            const fileUri = vscode.Uri.joinPath(ws.uri, rel);
            const stat = await vscode.workspace.fs.stat(fileUri);
            if (stat.size / 1024 > maxKB) return;
            const doc = await vscode.workspace.openTextDocument(fileUri);
            const symbols = await indexFile(doc);
            allSymbols.push(...symbols);
          });
        }
        await queue.onIdle();
      }
    );

    const indexUri = vscode.Uri.joinPath(ws.uri, '.docsmith-index.json');
    await vscode.workspace.fs.writeFile(indexUri, Buffer.from(JSON.stringify(allSymbols, null, 2)));
    vscode.window.showInformationMessage(`DocSmith: indexed ${allSymbols.length} symbol(s).`);
  });

	const genCmd = vscode.commands.registerCommand('docsmith.generateDocsFromIndex', async () => {
    const ws = vscode.workspace.workspaceFolders?.[0];
    if (!ws) return vscode.window.showErrorMessage('Buka folder project dulu.');
    const indexUri = vscode.Uri.joinPath(ws.uri, '.docsmith-index.json');

    // Baca index
    let list: any[];
    try {
      const buf = await vscode.workspace.fs.readFile(indexUri);
      list = JSON.parse(Buffer.from(buf).toString('utf-8'));
    } catch {
      return vscode.window.showErrorMessage('Tidak menemukan .docsmith-index.json di root project.');
    }
    if (!Array.isArray(list) || list.length === 0) {
      return vscode.window.showWarningMessage('Index kosong. Jalankan "DocSmith: Scan Project" dulu.');
    }

    const out = vscode.window.createOutputChannel('DocSmith');
    out.show(true);
    const docsDir = vscode.Uri.joinPath(ws.uri, 'docs', 'code');
    await vscode.workspace.fs.createDirectory(docsDir);

    let ok = 0, fail = 0;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'DocSmith: generating docs…', cancellable: true },
      async (_p, token) => {
        for (let i = 0; i < list.length; i++) {
          if (token.isCancellationRequested) break;
          const bundle = list[i];

          try {
            const { json, md } = await callDocSmith(bundle);

            const base = (bundle.FILE_PATH || `symbol_${i}`).split(/[\\/]/).join('__');
            const jsonUri = vscode.Uri.joinPath(docsDir, `${base}.json`);
            const mdUri = vscode.Uri.joinPath(docsDir, `${base}.md`);
            await vscode.workspace.fs.writeFile(jsonUri, Buffer.from(JSON.stringify(json, null, 2)));
            await vscode.workspace.fs.writeFile(mdUri, Buffer.from(md, 'utf-8'));

            ok++;
          } catch (e: any) {
            out.appendLine(`Gagal: ${bundle?.FILE_PATH ?? '(unknown)'} → ${e?.message ?? e}`);
            fail++;
          }
        }
      }
    );

    vscode.window.showInformationMessage(`DocSmith: selesai. success=${ok}, fail=${fail}`);
  });

  context.subscriptions.push(cmd, genCmd);
}

export function deactivate() {}
