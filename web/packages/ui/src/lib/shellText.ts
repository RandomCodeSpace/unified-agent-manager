// The commands in a shell text, as far as a page can tell without the shell.

/** A word without its quotes. `open`: a part of it is only known when it runs ($x, $(…), a*, {a,b}). */
export interface Word {
  text: string;
  open: boolean;
}

/** One command; `line` is where it starts, counted from 1. */
export interface ShellCommand {
  /** NAME=value before the command, or alone. */
  settings: Word[];
  words: Word[];
  line: number;
  /** The files that `>` writes and `<` reads. */
  files: { write: boolean; word: Word }[];
  /** The text in the command itself that it gets to read. */
  input?: Word;
}

/** Words before a command that belong to the shell. */
const KEYWORD = /^(?:if|then|elif|else|while|until|do|time|coproc|function|!|\{)$/;
export const SETTING = /^\w+(?:\[[^\]]*\])?\+?=/;
/** Signs without quotes that the shell replaces by names: of files, or each of a list. */
const REPLACED = /[*?]|\[.+\]|\{.*(?:,|\.\.).*\}/;
/** A calculation: its < and > are of numbers. */
const CALCULATION = /^\$?\(\([\w\s+*/%<>=!&|^~?:,$[\]{}#-]*\)\)/;
const MAX_NESTED = 40;

class Reader {
  readonly commands: ShellCommand[] = [];
  whole = true;
  private readonly text: string;
  private at = 0;
  private line = 1;
  private nested = 0;
  /** Commands whose input is the text from the next line to the line `end`. */
  private waiting: { command: ShellCommand; end: string; tabs: boolean; plain: boolean }[] = [];

  constructor(text: string) {
    this.text = text;
    this.commandsTo('');
    if (this.waiting.length) this.whole = false;
  }

  private get rest(): string {
    return this.text.slice(this.at);
  }

  private take(length: number): string {
    const passed = this.text.slice(this.at, this.at + length);
    this.at += length;
    for (const c of passed) if (c === '\n') this.line++;
    return passed;
  }

  /** What `pattern` finds here, else all of the rest: then the text ends too early. */
  private takeWhole(pattern: RegExp): string {
    const found = pattern.exec(this.rest)?.[0];
    if (found === undefined) this.whole = false;
    return this.take(found?.length ?? this.rest.length);
  }

  /** What `$` or a backtick starts; the commands in it are read too. */
  private expansion(): Word {
    const from = this.at;
    const { rest } = this;
    if (++this.nested > MAX_NESTED) this.takeWhole(/^$/);
    else if (rest.startsWith('`')) {
      this.take(1);
      this.commandsTo('`');
      // One more level of quotes, for a command in a command.
      if (/\\[`$\\]/.test(this.text.slice(from, this.at))) this.whole = false;
    } else if (CALCULATION.test(rest)) this.takeWhole(CALCULATION);
    else if (rest.startsWith('$(')) {
      this.take(2);
      this.commandsTo(')');
    } else if (rest.startsWith('${')) {
      this.take(2);
      // Whether ' is a quote here depends on what is around it.
      if (this.partsTo('}', /^[^}'"\\$`]+/).text.includes("'")) this.whole = false;
    } else if (rest.startsWith("$'")) this.takeWhole(/^\$'(?:[^'\\]|\\[^])*'/);
    else this.take(/^\$(?:\w+|[?$!#@*-])?/.exec(rest)![0].length);
    this.nested--;
    return { text: this.text.slice(from, this.at), open: true };
  }

  /** The parts up to `end`, which it passes too. */
  private partsTo(end: string, plain: RegExp): Word {
    const all: Word = { text: '', open: false };
    while (this.at < this.text.length && this.text[this.at] !== end) {
      const length = plain.exec(this.rest)?.[0].length;
      if (this.text[this.at] === "'") all.text += "'";
      const next = length ? { text: this.take(length), open: false } : this.part();
      all.text += next.text;
      all.open ||= next.open;
    }
    if (!this.take(1)) this.whole = false;
    return all;
  }

  /** The part of a word that starts here: quotes, an expansion, or plain characters. */
  private part(): Word {
    const c = this.text[this.at];
    if (c === '$' || c === '`') return this.expansion();
    if (c === '"') {
      this.take(1);
      return this.partsTo('"', /^[^"\\$`]+/);
    }
    if (c === "'") return { text: this.takeWhole(/^'[^']*'/).slice(1, -1), open: false };
    if (c === '\\') return { text: this.take(2).slice(1).replace('\n', ''), open: false };
    return { text: this.take(/^[^\s'"\\$`;|&<>()]+/.exec(this.rest)?.[0].length ?? 1), open: false };
  }

  private inputTexts() {
    for (const { command, end, tabs, plain } of this.waiting) {
      const from = this.at;
      let to = from;
      for (;;) {
        const next = this.text.indexOf('\n', to);
        const row = this.text.slice(to, next < 0 ? undefined : next);
        if ((tabs ? row.replace(/^\t+/, '') : row) === end) break;
        if (next < 0) {
          this.whole = false;
          to = this.text.length;
          break;
        }
        to = next + 1;
      }
      command.input = { text: this.text.slice(from, to), open: false };
      while (!plain && this.at < to) {
        const c = this.text[this.at];
        if (c === '$' || c === '`') {
          this.expansion();
          command.input.open = true;
        } else this.take(c === '\\' ? 2 : 1);
      }
      // A command in the text goes on after its end.
      if (this.at > to) this.whole = false;
      else this.take(to - this.at);
      this.take(/^.*\n?/.exec(this.rest)![0].length);
    }
    this.waiting = [];
  }

  /** Reads the commands up to `end`, '' for the end of the text. */
  private commandsTo(end: string) {
    let command: ShellCommand = { settings: [], words: [], line: this.line, files: [] };
    let word: Word | undefined;
    /** `word` with a space for each part in quotes. */
    let bare = '';
    let [from, to] = [0, 0];
    /** What the next word is, where it is not one of the command. */
    let wordIs: ((w: Word, quoted: boolean) => void) | undefined;
    /** The `case` that are open here, and whether a pattern of one comes next. */
    let cases = 0;
    let pattern = false;
    const endWord = () => {
      if (!word) return;
      const { words, settings } = command;
      word.open ||= REPLACED.test(bare);
      if (wordIs) wordIs(word, this.text.slice(from, to) !== word.text);
      else if (words.length) words.push(word);
      else if (SETTING.test(word.text)) settings.push(word);
      else if (!KEYWORD.test(word.text)) words.push(word);
      word = wordIs = undefined;
      bare = '';
      if (words[0]?.text === 'case' && words.length === 3) {
        cases++;
        pattern = true;
        endCommand();
      }
    };
    const endCommand = () => {
      endWord();
      const { words, settings, files } = command;
      if (words[0]?.text === 'esac') cases--;
      if (words.length || settings.length || files.length) this.commands.push(command);
      command = { settings: [], words: [], line: this.line, files: [] };
      wordIs = undefined;
    };
    while (this.at < this.text.length) {
      if (pattern) {
        pattern = false;
        this.take(/^(?:\s|#.*)*/.exec(this.rest)![0].length);
        if (!/^esac\b/.test(this.rest)) this.partsTo(')', /^[^)'"\\$`]+/);
        continue;
      }
      const { rest } = this;
      const c = rest[0];
      if (c === end) {
        this.take(1);
        return endCommand();
      }
      if (c === '\n') {
        endCommand();
        this.take(1);
        this.inputTexts();
        command.line = this.line;
      } else if (rest.startsWith('\\\n')) this.take(2);
      else if (/\s/.test(c)) {
        endWord();
        this.take(1);
      } else if (c === '#' && !word) this.take(/^.*/.exec(rest)![0].length);
      else if (/^[<>]\(/.test(rest)) {
        const start = this.at;
        this.take(2);
        this.inBrackets();
        word = { text: `${word?.text ?? ''}${this.text.slice(start, this.at)}`, open: true };
      } else if (/^(?:&?>|<)/.test(rest)) {
        // The number of an output, as in 2>, is no word.
        if (/^\d+$/.test(word?.text ?? '')) {
          word = undefined;
          bare = '';
        }
        endWord();
        const sign = this.take(/^(?:&?>>?\|?|<<<|<<-?|<>?)/.exec(rest)![0].length);
        const of = command;
        if (/^&(?:\d|-)/.test(this.rest)) this.take(2);
        else if (sign === '<<<') wordIs = (w) => void (of.input = w);
        else if (sign.startsWith('<<'))
          wordIs = (w, plain) => void this.waiting.push({ command: of, end: w.text, tabs: sign === '<<-', plain });
        else {
          if (this.rest.startsWith('&')) this.take(1);
          wordIs = (w) => void of.files.push({ write: sign !== '<', word: w });
        }
      } else if (/^[|&;)]/.test(rest)) {
        endCommand();
        const next = cases > 0 && /^;(?:;&?|&)/.exec(rest);
        this.take(next ? next[0].length : 1);
        pattern = !!next;
      } else if (c === '(') {
        endCommand();
        if (CALCULATION.test(rest)) this.takeWhole(CALCULATION);
        else {
          this.take(1);
          this.inBrackets();
        }
      } else {
        if (!word) {
          from = this.at;
          if (!command.words.length) command.line = this.line;
        }
        const next = this.part();
        bare += /['"\\$`]/.test(c) ? ' ' : next.text;
        to = this.at;
        word = { text: (word?.text ?? '') + next.text, open: !!word?.open || next.open };
      }
    }
    endCommand();
    if (end) this.whole = false;
  }

  private inBrackets() {
    if (++this.nested > MAX_NESTED) this.takeWhole(/^$/);
    else this.commandsTo(')');
    this.nested--;
  }
}

/** Every command of `text`, those in $(…) and in brackets too. `whole` is false when it cannot be read to its end. */
export function shellCommands(text: string): { commands: ShellCommand[]; whole: boolean } {
  const { commands, whole } = new Reader(text);
  return { commands, whole };
}
