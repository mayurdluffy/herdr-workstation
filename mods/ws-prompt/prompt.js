export function promptTarget(focus, liveAgents) {
  if (!focus) return null;
  const current = liveAgents.filter(agent => agent.space === focus.space && agent.tab === focus.tab);
  const address = focus.shown ?? focus.agent ?? focus.terminal;
  return current.find(agent => agent.address === address) ?? (current.length === 1 ? current[0] : null);
}

export function promptArgs(address, text) {
  if (!text.trim()) return { error: "Write a prompt first." };
  if (text.startsWith("!") && !text.slice(1).trim()) return { error: "Write a shell command after !." };
  // Keep pasted text from emitting terminal control sequences. LF and tab are
  // Markdown content, and CRLF is a normal line ending.
  if (/[\x00-\x08\x0b\x0c\x0d-\x1f\x7f-\x9f]/.test(text.replace(/\r\n/g, "\n"))) {
    return { error: "Remove terminal control characters before sending." };
  }
  // The prompt is a single argument. Leave room below the OS argument limit.
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0);
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (bytes > 100000) return { error: "This prompt is over 100 KB. Split it into smaller messages." };
  }
  // The composer allows both idle and done. Core's exact idle filter rejects done.
  return { args: ["send", "--", address, text] };
}
