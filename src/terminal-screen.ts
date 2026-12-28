/**
 * A deliberately small VT screen model for the Freebuff TUI. The bridge only
 * needs the *visible* pane — readiness footers, login gates, confirmation
 * boxes, error copy — not scrollback or text styling. Raw PTY history is a sea
 * of redraws and cursor moves; matching patterns against it produces ghost
 * matches from screens that are no longer visible.
 */

const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

/** Strip ANSI/VT escape sequences for logs and pattern matching. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '').replace(/\r\n?/g, '\n');
}

export class TerminalScreen {
  readonly rows: number;
  readonly cols: number;
  private grid: string[][];
  private row = 0;
  private col = 0;
  private savedRow = 0;
  private savedCol = 0;
  private scrollTop = 0;
  private scrollBottom: number;
  private mode: 'text' | 'escape' | 'csi' | 'osc' | 'osc-escape' = 'text';
  private csi = '';

  constructor(rows = 40, cols = 120) {
    this.rows = Math.max(4, Math.floor(rows));
    this.cols = Math.max(20, Math.floor(cols));
    this.scrollBottom = this.rows - 1;
    this.grid = this.blankGrid();
  }

  private blankGrid(): string[][] {
    return Array.from({ length: this.rows }, () => Array<string>(this.cols).fill(' '));
  }

  clear(): void {
    this.grid = this.blankGrid();
    this.row = 0;
    this.col = 0;
    this.savedRow = 0;
    this.savedCol = 0;
    this.scrollTop = 0;
    this.scrollBottom = this.rows - 1;
  }

  write(chunk: string): void {
    for (const char of chunk) {
      if (this.mode === 'osc') {
        if (char === '\x07') this.mode = 'text';
        else if (char === '\x1b') this.mode = 'osc-escape';
        continue;
      }
      if (this.mode === 'osc-escape') {
        this.mode = char === '\\' ? 'text' : 'osc';
        continue;
      }
      if (this.mode === 'escape') {
        this.mode = 'text';
        this.applyEscape(char);
        continue;
      }
      if (this.mode === 'csi') {
        if (char >= '@' && char <= '~') {
          this.applyCsi(this.csi, char);
          this.csi = '';
          this.mode = 'text';
        } else {
          this.csi += char;
        }
        continue;
      }
      switch (char) {
        case '\x1b':
          this.mode = 'escape';
          break;
        case '\r':
          this.col = 0;
          break;
        case '\n':
          this.lineFeed();
          break;
        case '\b':
          this.col = Math.max(0, this.col - 1);
          break;
        case '\t':
          this.col = Math.min(this.cols - 1, (Math.floor(this.col / 8) + 1) * 8);
          break;
        default: {
          const code = char.codePointAt(0) ?? 0;
          if (code < 0x20 || code === 0x7f) break;
          if (this.col >= this.cols) {
            this.col = 0;
            this.lineFeed();
          }
          this.grid[this.row]![this.col] = char;
          this.col += 1;
          if (this.col >= this.cols) this.col = this.cols - 1;
        }
      }
    }
  }

  /** Visible lines, right-trimmed, with trailing blank lines removed. */
  text(): string {
    const lines = this.grid.map((line) => line.join('').replace(/\s+$/g, ''));
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n');
  }

  private applyEscape(char: string): void {
    switch (char) {
      case '[':
        this.mode = 'csi';
        this.csi = '';
        break;
      case ']':
        this.mode = 'osc';
        break;
      case '7':
        this.savedRow = this.row;
        this.savedCol = this.col;
        break;
      case '8':
        this.row = this.savedRow;
        this.col = this.savedCol;
        break;
      case 'D':
        this.lineFeed();
        break;
      case 'M':
        this.reverseIndex();
        break;
      case 'E':
        this.lineFeed();
        this.col = 0;
        break;
      case 'c':
        this.clear();
        break;
      default:
        break;
    }
  }

  private lineFeed(): void {
    if (this.row === this.scrollBottom) this.scrollUp(1);
    else if (this.row < this.rows - 1) this.row += 1;
  }

  private reverseIndex(): void {
    if (this.row === this.scrollTop) this.scrollDown(1);
    else if (this.row > 0) this.row -= 1;
  }

  private scrollUp(count: number): void {
    const n = Math.min(count, this.scrollBottom - this.scrollTop + 1);
    for (let i = 0; i < n; i += 1) {
      this.grid.splice(this.scrollTop, 1);
      this.grid.splice(this.scrollBottom, 0, Array<string>(this.cols).fill(' '));
    }
  }

  private scrollDown(count: number): void {
    const n = Math.min(count, this.scrollBottom - this.scrollTop + 1);
    for (let i = 0; i < n; i += 1) {
      this.grid.splice(this.scrollBottom, 1);
      this.grid.splice(this.scrollTop, 0, Array<string>(this.cols).fill(' '));
    }
  }

  private applyCsi(raw: string, final: string): void {
    const privateMode = /^[?>!]/.test(raw);
    const body = raw.replace(/^[?>!]+/, '');
    const params = body.split(';').map((part) => Number.parseInt(part, 10));
    const num = (index: number, fallback = 1): number => {
      const value = params[index];
      return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
    };
    const zeroBased = (index: number, fallback = 1): number => {
      const value = params[index];
      return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
    };

    switch (final) {
      case 'A':
        this.row = Math.max(this.scrollTop, this.row - num(0));
        break;
      case 'B':
        this.row = Math.min(this.scrollBottom, this.row + num(0));
        break;
      case 'C':
        this.col = Math.min(this.cols - 1, this.col + num(0));
        break;
      case 'D':
        this.col = Math.max(0, this.col - num(0));
        break;
      case 'E':
        this.row = Math.min(this.scrollBottom, this.row + num(0));
        this.col = 0;
        break;
      case 'F':
        this.row = Math.max(this.scrollTop, this.row - num(0));
        this.col = 0;
        break;
      case 'G':
        this.col = Math.max(0, Math.min(this.cols - 1, zeroBased(0) - 1));
        break;
      case 'd':
        this.row = Math.max(0, Math.min(this.rows - 1, zeroBased(0) - 1));
        break;
      case 'H':
      case 'f':
        this.row = Math.max(0, Math.min(this.rows - 1, zeroBased(0) - 1));
        this.col = Math.max(0, Math.min(this.cols - 1, zeroBased(1) - 1));
        break;
      case 'J':
        this.eraseDisplay(zeroBased(0, 0));
        break;
      case 'K':
        this.eraseLine(zeroBased(0, 0));
        break;
      case 'L': {
        const n = Math.min(num(0), this.scrollBottom - this.row + 1);
        for (let i = 0; i < n; i += 1) {
          this.grid.splice(this.scrollBottom, 1);
          this.grid.splice(this.row, 0, Array<string>(this.cols).fill(' '));
        }
        break;
      }
      case 'M': {
        const n = Math.min(num(0), this.scrollBottom - this.row + 1);
        for (let i = 0; i < n; i += 1) {
          this.grid.splice(this.row, 1);
          this.grid.splice(this.scrollBottom, 0, Array<string>(this.cols).fill(' '));
        }
        break;
      }
      case 'P': {
        const n = Math.min(num(0), this.cols - this.col);
        const line = this.grid[this.row]!;
        line.splice(this.col, n);
        while (line.length < this.cols) line.push(' ');
        break;
      }
      case '@': {
        const n = Math.min(num(0), this.cols - this.col);
        const line = this.grid[this.row]!;
        line.splice(this.col, 0, ...Array<string>(n).fill(' '));
        line.length = this.cols;
        break;
      }
      case 'X': {
        const n = Math.min(num(0), this.cols - this.col);
        this.grid[this.row]!.fill(' ', this.col, this.col + n);
        break;
      }
      case 'S':
        this.scrollUp(num(0));
        break;
      case 'T':
        this.scrollDown(num(0));
        break;
      case 's':
        this.savedRow = this.row;
        this.savedCol = this.col;
        break;
      case 'u':
        this.row = this.savedRow;
        this.col = this.savedCol;
        break;
      case 'r': {
        const top = zeroBased(0, 1) - 1;
        const bottom = zeroBased(1, this.rows) - 1;
        if (bottom > top) {
          this.scrollTop = Math.max(0, Math.min(this.rows - 1, top));
          this.scrollBottom = Math.max(this.scrollTop, Math.min(this.rows - 1, bottom));
          this.row = 0;
          this.col = 0;
        }
        break;
      }
      case 'h':
      case 'l':
        // Alternate-screen switches start/end a fresh visual surface.
        if (privateMode && params.some((value) => value === 47 || value === 1047 || value === 1049)) {
          this.clear();
        }
        break;
      default:
        // Styling (m), cursor visibility (h/l), titles, device attributes: no-op.
        break;
    }
  }

  private eraseDisplay(mode: number): void {
    if (mode === 2 || mode === 3) {
      this.grid = this.blankGrid();
      return;
    }
    if (mode === 0) {
      this.eraseLine(0);
      for (let r = this.row + 1; r < this.rows; r += 1) this.grid[r]!.fill(' ');
      return;
    }
    for (let r = 0; r < this.row; r += 1) this.grid[r]!.fill(' ');
    this.grid[this.row]!.fill(' ', 0, this.col + 1);
  }

  private eraseLine(mode: number): void {
    if (mode === 0) this.grid[this.row]!.fill(' ', this.col);
    else if (mode === 1) this.grid[this.row]!.fill(' ', 0, this.col + 1);
    else if (mode === 2) this.grid[this.row]!.fill(' ');
  }
}
