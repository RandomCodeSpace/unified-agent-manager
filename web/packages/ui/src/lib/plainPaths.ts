import { looksLikePath, sameNameTails, splitLine, withoutFences, type FileTails } from './filePaths.ts';
import { fileLabel, toLookAt } from './preview.ts';

/**
 * A path in prose that can be nothing else: at least one `/`, and it stands alone. A first part with a dot in it
 * (`github.com/a/b.go`, `example.org/x.js`) is a host's name, `@` starts a package's, `~` and `$` start another folder, and
 * a glob names no file.
 */
const PLAIN_PATH =
  /(?<![\p{L}\p{N}_./~@:#$%=\\*{}<>-])(?:\.{0,2}\/)?(?:\.?[\p{L}\p{N}_+-]+\/)(?:[\p{L}\p{N}_.@+-]+\/)*[\p{L}\p{N}_@+-][\p{L}\p{N}_.@+-]*\.[A-Za-z0-9]{1,10}(?::\d+(?:[-:]\d+)?)?(?![\p{L}\p{N}_/\\*-]|[.:][\p{L}\p{N}_/])/gu;

/** The paths `text` names outside code and links, each with an extension known here. */
export function plainPaths(text: string): { index: number; text: string }[] {
  if (!text.includes('/')) return [];
  return [...text.matchAll(PLAIN_PATH)]
    .filter((m) => fileLabel(m[0].replace(/:[\d:-]+$/, '')).format !== 'file')
    .map((m) => ({ index: m.index, text: m[0] }));
}

/** Whether `text`, plain words or what stands in `code` marks, names a file to look at (`toLookAt`), as a reply links it. */
export function namesPage(text: string, code: boolean): boolean {
  const paths = code ? [text].filter(looksLikePath) : plainPaths(text).map((path) => path.text);
  return paths.some((path) => toLookAt(splitLine(path).ref.replace(/#.*$/, '')));
}

/** `sameNameTails` for a whole reply: the files in its inline code, its links and its plain text, none in a code block. */
export function replyTails(text: string): FileTails {
  const words = withoutFences(text);
  const plain = plainPaths(words.replace(/`[^`\n]*`|\[[^\]\n]*\]\([^)\s]*\)/g, ' '));
  return sameNameTails(
    words,
    plain.map((path) => path.text),
  );
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** Marks the paths in a reply's prose as `file-path`, which links one once that exact file is known to exist. */
export function remarkPlainPaths(node: MdNode) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((child): MdNode[] => {
    const found = child.type === 'text' && child.value ? plainPaths(child.value) : [];
    if (!found.length) {
      remarkPlainPaths(child);
      return [child];
    }
    const out: MdNode[] = [];
    let at = 0;
    const text = (value: string) => ({ type: 'text', value });
    for (const path of found) {
      if (path.index > at) out.push(text(child.value!.slice(at, path.index)));
      out.push({ type: 'filePath', data: { hName: 'file-path' }, children: [text(path.text)] } as MdNode);
      at = path.index + path.text.length;
    }
    if (at < child.value!.length) out.push(text(child.value!.slice(at)));
    return out;
  });
}
