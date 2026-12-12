export interface TerminalBufferState { output: string; status: string; exitCode: number | null; truncated: boolean }
export function appendTerminalOutput(state: TerminalBufferState, text: string, budget: number = 128 * 1024): TerminalBufferState {
  const output = state.output + text;
  return { output: output.slice(-budget), status: state.status, exitCode: state.exitCode, truncated: state.truncated || output.length > budget };
}

// Native text is not a VT screen; consume streaming control sequences before displaying its transcript.
export class TerminalTextBuffer {
  private completed: string = '';
  private line: string[] = [];
  private cursor: number = 0;
  private mode: string = 'text';
  private parameters: string = '';
  private truncated: boolean = false;
  private budget: number;
  constructor(budget: number = 128 * 1024) { this.budget = budget; }

  reset(history: string): TerminalBufferState {
    this.completed = ''; this.line = []; this.cursor = 0;
    this.mode = 'text'; this.parameters = ''; this.truncated = false;
    return this.append(history);
  }

  append(text: string): TerminalBufferState {
    for (const character of text) {
      const code = character.charCodeAt(0);
      if (this.mode === 'string' || this.mode === 'string-escape') {
        if (code === 7 || (this.mode === 'string-escape' && character === '\\')) this.mode = 'text';
        else this.mode = code === 27 ? 'string-escape' : 'string';
        continue;
      }
      if (this.mode === 'escape') {
        this.mode = character === '[' ? 'csi' : character === ']' || character === 'P' || character === '^' || character === '_' ? 'string' :
          code >= 0x20 && code <= 0x2f ? 'intermediate' : 'text';
        this.parameters = '';
        continue;
      }
      if (this.mode === 'intermediate') {
        if (code >= 0x30 && code <= 0x7e) this.mode = 'text';
        continue;
      }
      if (this.mode === 'csi') {
        if (code >= 0x40 && code <= 0x7e) {
          this.control(character);
          this.mode = 'text';
        } else if (this.parameters.length < 64) this.parameters += character;
        continue;
      }
      if (code === 27) { this.mode = 'escape'; continue; }
      if (code === 0x9b) { this.mode = 'csi'; this.parameters = ''; continue; }
      if (character === '\r') { this.cursor = 0; continue; }
      if (character === '\n') {
        this.completed += this.line.join('') + '\n'; this.line = []; this.cursor = 0;
        if (this.completed.length > this.budget) { this.completed = this.completed.slice(-this.budget); this.truncated = true; }
        continue;
      }
      if (character === '\b') { this.cursor = Math.max(0, this.cursor - 1); continue; }
      if (character === '\t') { this.cursor = Math.min(this.budget, (Math.floor(this.cursor / 8) + 1) * 8); continue; }
      if (code < 32 || (code >= 0x7f && code <= 0x9f)) continue;
      while (this.line.length < this.cursor) this.line.push(' ');
      this.line[this.cursor++] = character;
      if (this.line.length > this.budget) {
        const removed = this.line.length - this.budget;
        this.line.splice(0, removed); this.cursor = Math.max(0, this.cursor - removed); this.truncated = true;
      }
    }
    const output = this.completed + this.line.join('');
    if (output.length > this.budget) {
      this.completed = this.completed.slice(output.length - this.budget);
      this.truncated = true;
    }
    return { output: output.slice(-this.budget), status: '', exitCode: null, truncated: this.truncated };
  }

  private control(final: string): void {
    const amount = Math.max(1, Number(this.parameters) || 1);
    if (final === 'K') {
      if (this.parameters === '2') this.line = [];
      else if (this.parameters === '1') { for (let index = 0; index <= this.cursor && index < this.line.length; index++) this.line[index] = ' '; }
      else this.line = this.line.slice(0, this.cursor);
    } else if (final === 'G') this.cursor = Math.min(this.budget, amount - 1);
    else if (final === 'C') this.cursor = Math.min(this.budget, this.cursor + amount);
    else if (final === 'D') this.cursor = Math.max(0, this.cursor - amount);
  }
}
export const DEFAULT_TERMINAL_ID = 'term-1';
