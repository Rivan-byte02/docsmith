import * as vscode from 'vscode';
import { Project, ClassDeclaration, MethodDeclaration } from 'ts-morph';

type SymbolBundle = {
  LANGUAGE: string;
  FILE_PATH: string;
  SELECTION_RANGE: string; // "L10-L42"
  CODE: string;
  CONTEXT_FILES: string;
  RUNTIME_HINTS: string;
  RECENT_DIFF: null;
  VCS_BRANCH: string;
  meta: { kind: 'function'|'class'|'method'|'route'; name: string; route?: { method?: string; path?: string } };
};

export async function indexFile(doc: vscode.TextDocument): Promise<SymbolBundle[]> {
  const code = doc.getText();
  const project = new Project({ useInMemoryFileSystem: true });
  const sf = project.createSourceFile('file.ts', code, { scriptKind: 3 });

  const bundles: SymbolBundle[] = [];
  const lang = doc.languageId === 'javascript' ? 'JavaScript' : 'TypeScript';

  // Top-level functions
  sf.getFunctions().forEach(fn => bundles.push(make(doc, fn.getStartLineNumber(), fn.getEndLineNumber(), fn.getText(),
    { kind: 'function', name: fn.getName() ?? '<anonymous>' })));

  // Classes + methods (NestJS routes if present)
  sf.getClasses().forEach((cls: ClassDeclaration) => {
    const cName = cls.getName() ?? 'AnonymousClass';
    const base = cls.getDecorators().find(d => d.getName() === 'Controller')
      ?.getCallExpression()?.getArguments()?.[0]?.getText()?.replace(/['"`]/g, '');

    bundles.push(make(doc, cls.getStartLineNumber(), cls.getEndLineNumber(), cls.getText(),
      { kind: 'class', name: cName }));

    cls.getMethods().forEach((m: MethodDeclaration) => {
      const routeDec = m.getDecorators().find(d => ['Get','Post','Put','Patch','Delete'].includes(d.getName()));
      const pathArg = routeDec?.getCallExpression()?.getArguments()?.[0]?.getText()?.replace(/['"`]/g, '');
      const path = joinPaths(base, pathArg);
      bundles.push(make(doc, m.getStartLineNumber(), m.getEndLineNumber(), m.getText(),
        { kind: routeDec ? 'route' : 'method', name: m.getName(), route: routeDec ? { method: routeDec.getName().toUpperCase(), path } : undefined }));
    });
  });

  return bundles;

  function make(d: vscode.TextDocument, start: number, end: number, code: string, meta: SymbolBundle['meta']): SymbolBundle {
    return {
      LANGUAGE: lang,
      FILE_PATH: d.uri.fsPath,
      SELECTION_RANGE: `L${start}-L${end}`,
      CODE: code,
      CONTEXT_FILES: 'neighbors: omitted',
      RUNTIME_HINTS: 'NestJS detected via decorators?',
      RECENT_DIFF: null,
      VCS_BRANCH: 'workspace',
      meta
    };
  }
}

function joinPaths(a?: string, b?: string) {
  const clean = (v?: string) => (v || '').replace(/['"`]/g, '').replace(/^\//,'');
  const A = clean(a), B = clean(b);
  if (!A && !B) return undefined;
  if (!A) return `/${B}`;
  if (!B) return `/${A}`;
  return `/${A}/${B}`;
}
