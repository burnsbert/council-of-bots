import headless from "@xterm/headless";
import serialize from "@xterm/addon-serialize";
import unicode11 from "@xterm/addon-unicode11";
import { fail } from "./store.js";

const SCROLLBACK = 200;
export const CHECKPOINT_BYTES = 8 * 1024 * 1024;
export const RECENT_BYTES = 256 * 1024;

export function checkGeometry(cols, rows) {
  if (
    !Number.isInteger(cols) ||
    cols < 2 ||
    cols > 240 ||
    !Number.isInteger(rows) ||
    rows < 2 ||
    rows > 100
  )
    fail(400, "Terminal requires 2–240 columns and 2–100 rows");
}

// xterm 6's serializer covers both cell buffers and application modes. The
// pinned headless version also exposes DECSTBM and cursor visibility internally.
function serializeScreen(term, addon) {
  const buffer = term._core._bufferService.buffer;
  let data = addon.serialize({ scrollback: SCROLLBACK });
  const origin = term.modes.originMode;
  if (buffer.scrollTop || buffer.scrollBottom !== term.rows - 1 || origin) {
    data += `\x1b[${buffer.scrollTop + 1};${buffer.scrollBottom + 1}r`;
    data += `\x1b[${buffer.y + 1 - (origin ? buffer.scrollTop : 0)};${buffer.x + 1}H`;
  }
  if (term._core.coreService.isCursorHidden) data += "\x1b[?25l";
  return data;
}

export class TerminalScreen {
  constructor(emit, cols = 80, rows = 24) {
    this.emit = emit;
    this.term = new headless.Terminal({
      cols,
      rows,
      scrollback: SCROLLBACK,
      allowProposedApi: true,
      logLevel: "off",
    });
    this.term.loadAddon(new unicode11.Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.addon = new serialize.SerializeAddon();
    this.term.loadAddon(this.addon);
    this.truncated = false;
    this.term._core._bufferService.buffers.normal.lines.onTrim(() => {
      this.truncated = true;
    });
    this.seq = 0;
    this.tail = [];
    this.bytes = 0;
    this.checkpoint();
  }
  checkpoint() {
    const input = this.term._core._inputHandler;
    // A client cannot resume half an escape sequence from a reconstructed grid.
    if (
      input._parser.currentState !== input._parser.initialState ||
      input._stringDecoder._interim
    )
      return false;
    const data = serializeScreen(this.term, this.addon);
    if (Buffer.byteLength(data) > CHECKPOINT_BYTES) return false;
    const frame = {
      type: "checkpoint",
      seq: this.seq,
      cols: this.term.cols,
      rows: this.term.rows,
      truncated: this.truncated,
      data,
    };
    if (Buffer.byteLength(JSON.stringify(frame)) + 1 > CHECKPOINT_BYTES) return false;
    this.saved = frame;
    this.tail = [];
    this.bytes = 0;
    return true;
  }
  append(frame) {
    this.emit(frame);
    this.tail.push(frame);
    this.bytes += Buffer.byteLength(JSON.stringify(frame)) + 1;
    if (this.bytes >= RECENT_BYTES / 2 || !this.saved) this.checkpoint();
    if (this.bytes > RECENT_BYTES) {
      this.saved = null;
      this.tail = [];
      this.bytes = 0;
    }
  }
  async write(data) {
    await new Promise((resolve) => this.term.write(data, resolve));
    this.append({ type: "output", seq: ++this.seq, data });
  }
  resize(cols, rows) {
    this.term.resize(cols, rows);
    this.append({ type: "resize", seq: ++this.seq, cols, rows });
  }
  // The visible rows as plain text.
  lines() {
    const buffer = this.term.buffer.active, rows = [];
    for (let i = 0; i < this.term.rows; i++) rows.push(buffer.getLine(buffer.viewportY + i)?.translateToString(true) ?? "");
    return rows;
  }
  // Keep cell styling for prompts where placeholder text looks like a draft.
  visibleCursor() {
    if (this.term._core.coreService.isCursorHidden) return null;
    const buffer = this.term.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    return { row: row - buffer.viewportY, column: buffer.cursorX, line: buffer.getLine(row) };
  }
  frames() {
    if (!this.saved)
      fail(
        503,
        "Terminal is between recoverable screen checkpoints. Reconnect shortly.",
      );
    return [this.saved, ...this.tail];
  }
  dispose() {
    this.term.dispose();
  }
}
