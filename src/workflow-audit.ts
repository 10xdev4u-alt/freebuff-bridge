/**
 * Heuristic workflow audit used by `verify:release`:
 * - action `uses:` references must be pinned to full commit SHAs with `# vX.Y.Z` comments
 *   (local `./` actions allowed; `docker://` actions must be digest-pinned);
 * - `pull_request_target` is forbidden in the top-level `on` trigger.
 *
 * The scanner understands the YAML subset used by GitHub Actions workflows: block mappings and
 * sequences, comments, block scalars, quoted keys, and flow mappings/sequences for step/job
 * declarations. It is deliberately dependency-free and read-only, and ignores `uses` keys in
 * arbitrary mappings such as `env`/`with`.
 */

export interface WorkflowAuditState {
  pinIssues: string[];
  triggerIssues: string[];
  yamlIssues: string[];
  actionUses: number;
}

interface WorkflowScanLine {
  lineNo: number;
  indent: number;
  /** Comment-stripped content with leading/trailing whitespace removed. */
  text: string;
  /** Trimmed raw line including any inline comment. */
  raw: string;
  /** Comment text (without leading `#`). */
  comment: string;
}

interface BlockScalarState {
  /** Indentation of the mapping key that owns the scalar; content must be deeper. */
  baseIndent: number;
  /** Explicit indentation indicator target (`|2`), when present. */
  explicitIndent?: number;
  /** Indentation of the first non-empty content line, when no explicit indicator. */
  contentIndent?: number;
}

/** A quote opens a YAML quoted scalar only at a token boundary, not inside a plain scalar (e.g. Don't). */
function isYamlQuoteStart(text: string, index: number): boolean {
  const quote = text[index];
  if (quote !== '"' && quote !== "'") return false;
  let prev = index - 1;
  while (prev >= 0 && /[ \t\r\n]/.test(text[prev]!)) prev -= 1;
  if (prev < 0) return true;
  return '[,{:-?'.includes(text[prev]!);
}

function splitYamlComment(raw: string): { value: string; comment: string; openQuote?: '"' | "'" } {
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote === '"') {
      if (ch === '\\') i += 1;
      else if (ch === '"') quote = undefined;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (raw[i + 1] === "'") i += 1;
        else quote = undefined;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(raw, i)) {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]!))) {
      return { value: raw.slice(0, i).trimEnd(), comment: raw.slice(i + 1).trim() };
    }
  }
  return { value: raw, comment: '', ...(quote ? { openQuote: quote } : {}) };
}

function closingQuoteIndex(text: string, start: number): number {
  const quote = text[start];
  for (let i = start + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote === '"' && ch === '\\') i += 1;
    else if (quote === "'" && ch === "'" && text[i + 1] === "'") i += 1;
    else if (ch === quote) return i;
  }
  return -1;
}

function findQuotedScalarClose(text: string, quote: '"' | "'", start = 0): number {
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote === '"' && ch === '\\') {
      i += 1;
      continue;
    }
    if (quote === "'" && ch === "'" && text[i + 1] === "'") {
      i += 1;
      continue;
    }
    if (ch === quote) return i;
  }
  return -1;
}

function findMatchingDelimiter(text: string, openIndex: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(text, i)) {
      const end = closingQuoteIndex(text, i);
      if (end < 0) return -1;
      i = end;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findTopLevelColon(text: string, start = 0, end = text.length): number {
  let depth = 0;
  for (let i = start; i < end; i += 1) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(text, i)) {
      const close = closingQuoteIndex(text, i);
      if (close < 0 || close >= end) return -1;
      i = close;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') depth += 1;
    else if (ch === ']' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ':' && depth === 0) return i;
  }
  return -1;
}

function unquoteYamlScalar(raw: string): string {
  const value = raw.trim();
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'string') return parsed;
    } catch {
      // Fall back to stripping the surrounding quotes.
    }
    return value.slice(1, -1);
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function stripListDash(text: string): { content: string; offset: number } {
  const match = /^-\s*/.exec(text);
  if (!match) return { content: text, offset: 0 };
  return { content: text.slice(match[0].length), offset: match[0].length };
}

function parseBlockScalarHeader(content: string, indent: number): BlockScalarState | undefined {
  const dash = /^-\s+/.exec(content);
  const baseIndent = dash ? indent + dash[0].length : indent;
  // YAML allows indentation and chomping indicators in either order: |2+, |+2, >2+, >+2.
  const keyMatch = /:\s*([|>])(?:([0-9]+)([+-])?|([+-])([0-9]+)?)?\s*$/.exec(content);
  const seqMatch = dash ? /^-\s+([|>])(?:([0-9]+)([+-])?|([+-])([0-9]+)?)?\s*$/.exec(content) : null;
  const match = keyMatch ?? seqMatch;
  if (!match) return undefined;
  const digits = match[2] ?? match[5] ?? '';
  return {
    baseIndent,
    ...(digits ? { explicitIndent: baseIndent + Number(digits) } : {}),
  };
}

/**
 * Strip comments and drop block-scalar bodies (`run: |`, `name: >`, ...) using the scalar's
 * actual content indentation so sibling mapping keys after the scalar are still scanned.
 */
function cleanWorkflowLines(text: string): WorkflowScanLine[] {
  const lines: WorkflowScanLine[] = [];
  let blockScalar: BlockScalarState | undefined;
  let multilineQuote: '"' | "'" | undefined;
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    if (blockScalar) {
      if (rawLine.trim() === '') continue;
      const rawIndent = rawLine.length - rawLine.trimStart().length;
      if (blockScalar.contentIndent === undefined) {
        if (rawIndent > blockScalar.baseIndent) {
          blockScalar.contentIndent = blockScalar.explicitIndent ?? rawIndent;
          if (rawIndent >= blockScalar.contentIndent) continue;
        }
        blockScalar = undefined;
      } else if (rawIndent >= blockScalar.contentIndent) {
        continue;
      } else {
        blockScalar = undefined;
      }
    }
    let value: string;
    let comment: string;
    let quoteLine = false;
    if (multilineQuote !== undefined) {
      quoteLine = true;
      const close = findQuotedScalarClose(rawLine, multilineQuote);
      if (close < 0) {
        value = rawLine;
        comment = '';
      } else {
        const rest = splitYamlComment(rawLine.slice(close + 1));
        value = `${rawLine.slice(0, close + 1)}${rest.value}`;
        comment = rest.comment;
        multilineQuote = undefined;
      }
    } else {
      const split = splitYamlComment(rawLine);
      value = split.value;
      comment = split.comment;
      if (split.openQuote) multilineQuote = split.openQuote;
    }
    const content = value.trim();
    if (!content) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    lines.push({ lineNo: index + 1, indent, text: content, raw: rawLine.trim(), comment });
    // Lines inside/starting a multi-line quoted scalar are never block-scalar headers.
    if (!quoteLine && multilineQuote === undefined) {
      const header = parseBlockScalarHeader(content, indent);
      if (header) blockScalar = header;
    }
  }
  return lines;
}

function parseBlockKeyValue(raw: string): { key: string; rawRest: string; value: string; comment: string } | undefined {
  const colon = findTopLevelColon(raw);
  if (colon < 0) return undefined;
  const key = unquoteYamlScalar(raw.slice(0, colon));
  if (!key) return undefined;
  const rawRest = raw.slice(colon + 1).trim();
  const { value, comment } = splitYamlComment(rawRest);
  return { key, rawRest, value: value.trim(), comment };
}

function flowCollectionDelta(text: string): number {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(text, i)) {
      const end = closingQuoteIndex(text, i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
  }
  return depth;
}

function flowMappingHasForbiddenTrigger(inner: string): boolean {
  return splitFlowMappingEntries(inner).some(([key]) => key === 'pull_request_target');
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(text, i)) {
      const end = closingQuoteIndex(text, i);
      if (end < 0) break;
      i = end;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') depth += 1;
    else if (ch === ']' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function splitFlowMappingEntries(inner: string): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const part of splitTopLevel(inner, ',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = findTopLevelColon(trimmed);
    if (colon < 0) continue;
    entries.push([unquoteYamlScalar(trimmed.slice(0, colon)), trimmed.slice(colon + 1).trim()]);
  }
  return entries;
}

/** Leading anchor/alias token at a YAML node boundary (start of a value/key/item). */
function leadingAnchorOrAlias(text: string): string | undefined {
  const match = /^([&*][A-Za-z0-9_-]+)(?=$|[\s,\[\]{}])/.exec(text.trimStart());
  return match?.[1];
}

/** Leading explicit YAML tag token (`!tag`, `!!str`, `!<...>`) at a node boundary. */
function leadingYamlTag(text: string): string | undefined {
  const match = /^(![^\s,\[\]{}]*)/.exec(text.trimStart());
  return match?.[1];
}

/** Remove an explicit-key indicator (`? `) before checking a key for unsupported tokens. */
function stripExplicitKeyIndicator(text: string): string {
  return text.trimStart().replace(/^\?(?:\s+|$)/, '').trimStart();
}

/** Nonempty plain scalar value (not flow collection, quoted scalar, anchor/alias, tag or block header). */
function isPlainScalarValue(value: string): boolean {
  if (value === '') return false;
  return !'{["\'&*!|>?'.includes(value[0]!);
}

/** Colon must be a valid flow mapping separator (followed by whitespace, flow indicator or end). */
function hasFlowMappingSeparator(text: string, colon: number, end: number): boolean {
  if (colon + 1 >= end) return true;
  const next = text[colon + 1]!;
  return /\s/.test(next) || ',[]{}'.includes(next);
}

/** Whether a closing quote occurs on a continuation line of a multi-line quoted scalar. */
function closingQuoteOnLine(text: string, quote: '"' | "'"): boolean {
  return findQuotedScalarClose(text, quote) >= 0;
}

/**
 * Explicitly reject YAML constructs the heuristic scanner does not model instead of
 * silently skipping them: document separators, anchors, aliases and merge keys.
 * Scans block nodes structurally (keys/values, sequence items), flow collections via
 * parseFlowNodeAt, tracks multi-line quoted scalars/comments across physical lines,
 * and skips continuation lines of nonempty plain scalars. Plain scalar text is not
 * scanned for anchors/aliases/merge keys, so shell-quoted decoys and punctuation
 * inside scalars stay valid.
 */
function findUnsupportedYamlIssues(rel: string, lines: WorkflowScanLine[]): string[] {
  const issues: string[] = [];
  let quoteState: '"' | "'" | undefined;
  let plainScalarOwnerIndent: number | undefined;
  let index = 0;

  type AuditResult = { lastIndex: number; pendingQuote?: '"' | "'"; plainScalarOwnerIndent?: number };

  const auditNodeContent = (rawContent: string, lineNo: number, lineIndex: number): AuditResult => {
    let content = rawContent.trim();
    let stripped = 0;
    while (content === '-' || content.startsWith('- ')) {
      if (content === '-') return { lastIndex: lineIndex };
      const before = content.length;
      content = content.slice(1).trimStart();
      stripped += before - content.length;
    }
    if (content === '') return { lastIndex: lineIndex };
    content = stripExplicitKeyIndicator(content);
    if (content === '') return { lastIndex: lineIndex };
    const keyIndent = lines[lineIndex]!.indent + stripped;

    const auditValue = (value: string, ownerIndent?: number): AuditResult => {
      if (value === '') return { lastIndex: lineIndex };
      const token = leadingAnchorOrAlias(value);
      if (token) {
        issues.push(`${rel}:${lineNo} unsupported YAML anchor/alias token (${token})`);
        return { lastIndex: lineIndex };
      }
      const tag = leadingYamlTag(value);
      if (tag) {
        issues.push(`${rel}:${lineNo} unsupported YAML tag (${tag})`);
        return { lastIndex: lineIndex };
      }
      if (value.startsWith('{') || value.startsWith('[')) {
        const buffer = collectFlowBuffer(lines, lineIndex, value);
        if (buffer) {
          auditUnsupportedFlowNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, issues);
          return { lastIndex: buffer.lastIndex };
        }
        return { lastIndex: lineIndex };
      }
      if (value.startsWith('"') || value.startsWith("'")) {
        const quote = value[0]! as '"' | "'";
        if (closingQuoteIndex(value, 0) < 0) return { lastIndex: lineIndex, pendingQuote: quote };
        return { lastIndex: lineIndex };
      }
      if (isPlainScalarValue(value) && ownerIndent !== undefined) {
        return { lastIndex: lineIndex, plainScalarOwnerIndent: ownerIndent };
      }
      return { lastIndex: lineIndex };
    };

    const colon = findTopLevelColon(content);
    if (colon >= 0) {
      const rawKey = stripExplicitKeyIndicator(content.slice(0, colon));
      if (rawKey === '<<') issues.push(`${rel}:${lineNo} unsupported YAML merge key (<<:)`);
      const keyToken = leadingAnchorOrAlias(rawKey);
      if (keyToken) issues.push(`${rel}:${lineNo} unsupported YAML anchor/alias token (${keyToken})`);
      const keyTag = leadingYamlTag(rawKey);
      if (keyTag) issues.push(`${rel}:${lineNo} unsupported YAML tag (${keyTag})`);
      return auditValue(content.slice(colon + 1).trim(), keyIndent);
    }
    return auditValue(content, lines[lineIndex]!.indent);
  };

  while (index < lines.length) {
    const line = lines[index]!;
    if (quoteState !== undefined) {
      if (closingQuoteOnLine(line.text, quoteState)) quoteState = undefined;
      index += 1;
      continue;
    }
    if (plainScalarOwnerIndent !== undefined) {
      if (line.indent > plainScalarOwnerIndent) {
        index += 1;
        continue;
      }
      plainScalarOwnerIndent = undefined;
    }
    if (line.indent === 0 && line.text.startsWith('%')) {
      issues.push(`${rel}:${line.lineNo} unsupported YAML directive`);
      index += 1;
      continue;
    }
    if (line.indent === 0 && /^(---|\.\.\.)(?:\s|$)/.test(line.text)) {
      issues.push(`${rel}:${line.lineNo} unsupported YAML document separator`);
      const rest = line.text.replace(/^(---|\.\.\.)/, '').trim();
      if (rest) {
        const result = auditNodeContent(rest, line.lineNo, index);
        index = result.lastIndex + 1;
        quoteState = result.pendingQuote;
        plainScalarOwnerIndent = result.plainScalarOwnerIndent;
      } else {
        index += 1;
      }
      continue;
    }
    const result = auditNodeContent(line.text, line.lineNo, index);
    index = result.lastIndex + 1;
    quoteState = result.pendingQuote;
    plainScalarOwnerIndent = result.plainScalarOwnerIndent;
  }
  return issues;
}

function triggerValueHasForbidden(raw: string): boolean {
  const value = raw.trim();
  if (!value) return false;
  if (value.startsWith('[')) {
    const end = findMatchingDelimiter(value, 0, '[', ']');
    const inner = value.slice(1, end < 0 ? value.length : end);
    return splitTopLevel(inner, ',').some((item) => {
      const entry = item.trim();
      if (!entry) return false;
      if (entry.startsWith('{')) {
        const mapEnd = findMatchingDelimiter(entry, 0, '{', '}');
        return flowMappingHasForbiddenTrigger(entry.slice(1, mapEnd < 0 ? entry.length : mapEnd));
      }
      const colon = findTopLevelColon(entry);
      if (colon >= 0) return unquoteYamlScalar(entry.slice(0, colon)) === 'pull_request_target';
      return unquoteYamlScalar(entry) === 'pull_request_target';
    });
  }
  if (value.startsWith('{')) {
    const end = findMatchingDelimiter(value, 0, '{', '}');
    return flowMappingHasForbiddenTrigger(value.slice(1, end < 0 ? value.length : end));
  }
  return unquoteYamlScalar(value) === 'pull_request_target';
}

/** Find top-level `on:` blocks that include a forbidden `pull_request_target` trigger. */
function findForbiddenTriggers(lines: WorkflowScanLine[]): number[] {
  const hits: number[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.indent !== 0) continue;
    const onMatch = /^(?:"on"|'on'|on)\s*:\s*(.*)$/.exec(line.text);
    if (!onMatch) continue;
    const rest = onMatch[1]!.trim();
    if (rest) {
      if (rest.startsWith('[') || rest.startsWith('{')) {
        let combined = rest;
        let next = index + 1;
        while (flowCollectionDelta(combined) > 0 && next < lines.length) {
          combined += `\n${lines[next]!.text}`;
          next += 1;
        }
        if (triggerValueHasForbidden(combined)) hits.push(line.lineNo);
        if (next - 1 > index) index = next - 1;
      } else if (triggerValueHasForbidden(rest)) {
        hits.push(line.lineNo);
      }
      continue;
    }
    const firstIndex = index + 1;
    if (firstIndex >= lines.length) continue;
    const first = lines[firstIndex]!;
    if (first.indent === 0 && !first.text.startsWith('-')) continue; // empty on value
    if (first.text.startsWith('-')) {
      // Block sequence, including zero-indented items at the same indent as `on:`.
      const childIndent = first.indent;
      for (let next = firstIndex; next < lines.length; next += 1) {
        const child = lines[next]!;
        if (child.indent === 0 && childIndent !== 0) break;
        if (child.indent < childIndent) break;
        if (child.indent !== childIndent) continue;
        if (!child.text.startsWith('-')) break;
        const item = child.text.replace(/^-\s*/, '').trim();
        if (item && triggerValueHasForbidden(item)) hits.push(child.lineNo);
      }
      continue;
    }
    if ((first.text.startsWith('[') || first.text.startsWith('{')) && first.indent > 0) {
      // Flow sequence/mapping value starting on the line below `on:`.
      let combined = first.text;
      let next = firstIndex + 1;
      while (flowCollectionDelta(combined) > 0 && next < lines.length) {
        combined += `\n${lines[next]!.text}`;
        next += 1;
      }
      if (triggerValueHasForbidden(combined)) hits.push(first.lineNo);
      index = next - 1;
      continue;
    }
    if (!first.text.includes(':') && first.indent > 0) {
      // Plain/quoted scalar value starting on the line below `on:`.
      if (triggerValueHasForbidden(first.text)) hits.push(first.lineNo);
      continue;
    }
    let childIndent: number | undefined;
    for (let next = firstIndex; next < lines.length; next += 1) {
      const child = lines[next]!;
      if (childIndent === undefined) {
        if (child.indent === 0) {
          if (child.text.startsWith('-')) childIndent = 0;
          else break;
        } else {
          childIndent = child.indent;
        }
      } else if (child.indent === 0 && childIndent !== 0) {
        break;
      }
      if (child.indent < childIndent) break;
      if (child.indent !== childIndent) continue;
      if (childIndent === 0 && !child.text.startsWith('-')) break;
      const body = child.text;
      if (body.startsWith('-')) {
        const item = body.replace(/^-\s*/, '').trim();
        if (item && triggerValueHasForbidden(item)) hits.push(child.lineNo);
        continue;
      }
      const colon = findTopLevelColon(body);
      if (colon >= 0) {
        if (unquoteYamlScalar(body.slice(0, colon)) === 'pull_request_target') hits.push(child.lineNo);
      } else if (body.startsWith('{') && triggerValueHasForbidden(body)) {
        hits.push(child.lineNo);
      }
    }
  }
  return hits;
}

function auditUsesValue(
  rel: string,
  lineNo: number,
  rawValue: string,
  fallbackComment: string,
  state: WorkflowAuditState,
): void {
  const { value: beforeComment, comment: ownComment } = splitYamlComment(rawValue);
  const value = unquoteYamlScalar(beforeComment);
  const comment = (ownComment || fallbackComment).trim();
  if (!value) {
    state.pinIssues.push(`${rel}:${lineNo} uses must be owner/repo[/path]@<40-hex-sha> (empty)`);
    return;
  }
  if (value.startsWith('./')) return;
  state.actionUses += 1;
  if (value.startsWith('docker://')) {
    if (!/^docker:\/\/[^\s@]+@sha256:[0-9a-f]{64}$/.test(value)) {
      state.pinIssues.push(`${rel}:${lineNo} docker action must be pinned by digest (${value})`);
    }
    return;
  }
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) {
    state.pinIssues.push(`${rel}:${lineNo} uses must be owner/repo[/path]@<40-hex-sha> (${value})`);
    return;
  }
  const action = value.slice(0, at);
  const ref = value.slice(at + 1);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?$/.test(action)) {
    state.pinIssues.push(`${rel}:${lineNo} invalid action reference (${value})`);
    return;
  }
  if (!/^[0-9a-f]{40}$/.test(ref)) state.pinIssues.push(`${rel}:${lineNo} ${action} must be pinned to a 40-hex commit SHA (got ${ref})`);
  if (!/^v\d+\.\d+\.\d+(?=$|\s)/.test(comment)) {
    state.pinIssues.push(`${rel}:${lineNo} ${action} missing version comment (# vX.Y.Z)`);
  }
}

interface FlowRange {
  start: number;
  end: number;
}

function trimFlowRange(text: string, start: number, end: number): FlowRange {
  let left = start;
  let right = end;
  while (left < right && /\s/.test(text[left]!)) left += 1;
  while (right > left && /\s/.test(text[right - 1]!)) right -= 1;
  return { start: left, end: right };
}

function splitTopLevelRanges(text: string, start: number, end: number): FlowRange[] {
  const ranges: FlowRange[] = [];
  let partStart = start;
  let depth = 0;
  for (let i = start; i < end; i += 1) {
    const ch = text[i]!;
    if ((ch === '"' || ch === "'") && isYamlQuoteStart(text, i)) {
      const close = closingQuoteIndex(text, i);
      if (close < 0 || close >= end) break;
      i = close;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') depth += 1;
    else if (ch === ']' || ch === '}' || ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      ranges.push({ start: partStart, end: i });
      partStart = i + 1;
    }
  }
  ranges.push({ start: partStart, end });
  return ranges;
}

interface FlowMapEntry {
  key: string;
  rawKey: string;
  valueText: string;
  valueNode?: FlowNode;
  keyOffset: number;
  valueOffset: number;
}

interface FlowSeqItem {
  valueText: string;
  valueNode?: FlowNode;
  offset: number;
}

type FlowNode =
  | { kind: 'map'; entries: FlowMapEntry[] }
  | { kind: 'seq'; items: FlowSeqItem[] }
  | { kind: 'scalar'; text: string };

function parseFlowNodeAt(text: string, startInput: number, endInput: number): FlowNode {
  const { start, end } = trimFlowRange(text, startInput, endInput);
  if (start >= end) return { kind: 'scalar', text: '' };
  const first = text[start]!;
  if (first === '{') {
    const close = findMatchingDelimiter(text, start, '{', '}');
    const mapEnd = close < 0 || close > end ? end : close;
    const entries: FlowMapEntry[] = [];
    for (const range of splitTopLevelRanges(text, start + 1, mapEnd)) {
      const trimmed = trimFlowRange(text, range.start, range.end);
      if (trimmed.start >= trimmed.end) continue;
      const colon = findTopLevelColon(text, trimmed.start, trimmed.end);
      if (colon < 0) continue;
      const rawKey = text.slice(trimmed.start, colon);
      const key = unquoteYamlScalar(rawKey);
      const valueRange = trimFlowRange(text, colon + 1, trimmed.end);
      const valueText = text.slice(valueRange.start, valueRange.end);
      const entry: FlowMapEntry = {
        key,
        rawKey,
        valueText,
        keyOffset: trimmed.start,
        valueOffset: valueRange.start,
      };
      if (valueText.startsWith('{') || valueText.startsWith('[')) {
        entry.valueNode = parseFlowNodeAt(text, valueRange.start, valueRange.end);
      }
      entries.push(entry);
    }
    return { kind: 'map', entries };
  }
  if (first === '[') {
    const close = findMatchingDelimiter(text, start, '[', ']');
    const seqEnd = close < 0 || close > end ? end : close;
    const items: FlowSeqItem[] = [];
    for (const range of splitTopLevelRanges(text, start + 1, seqEnd)) {
      const trimmed = trimFlowRange(text, range.start, range.end);
      if (trimmed.start >= trimmed.end) continue;
      const valueText = text.slice(trimmed.start, trimmed.end);
      const item: FlowSeqItem = { valueText, offset: trimmed.start };
      if (valueText.startsWith('{') || valueText.startsWith('[')) {
        item.valueNode = parseFlowNodeAt(text, trimmed.start, trimmed.end);
      }
      items.push(item);
    }
    return { kind: 'seq', items };
  }
  return { kind: 'scalar', text: unquoteYamlScalar(text.slice(start, end)) };
}

interface FlowBufferLine {
  start: number;
  end: number;
  lineNo: number;
  comment: string;
}

interface FlowBuffer {
  text: string;
  lines: FlowBufferLine[];
  lastIndex: number;
}

function collectFlowBuffer(lines: WorkflowScanLine[], startIndex: number, firstFragment: string): FlowBuffer | undefined {
  const first = lines[startIndex]!;
  let text = firstFragment;
  const bufferLines: FlowBufferLine[] = [
    { start: 0, end: firstFragment.length, lineNo: first.lineNo, comment: first.comment },
  ];
  let next = startIndex + 1;
  while (flowCollectionDelta(text) > 0 && next < lines.length) {
    const line = lines[next]!;
    const start = text.length + 1;
    text += `\n${line.text}`;
    bufferLines.push({ start, end: text.length, lineNo: line.lineNo, comment: line.comment });
    next += 1;
  }
  if (flowCollectionDelta(text) > 0) return undefined;
  return { text, lines: bufferLines, lastIndex: next - 1 };
}

function flowLineAtOffset(buffer: FlowBuffer, offset: number): FlowBufferLine | undefined {
  return buffer.lines.find((line) => offset >= line.start && offset <= line.end) ?? buffer.lines[buffer.lines.length - 1];
}

function auditUnsupportedFlowEntryTokens(
  rawKey: string,
  valueText: string,
  lineNo: number,
  rel: string,
  issues: string[],
): void {
  const key = stripExplicitKeyIndicator(rawKey);
  if (key === '<<') issues.push(`${rel}:${lineNo} unsupported YAML merge key (<<:)`);
  for (const candidate of [key, valueText]) {
    const token = leadingAnchorOrAlias(candidate);
    if (token) issues.push(`${rel}:${lineNo} unsupported YAML anchor/alias token (${token})`);
    const tag = leadingYamlTag(candidate);
    if (tag) issues.push(`${rel}:${lineNo} unsupported YAML tag (${tag})`);
  }
}

function auditUnsupportedFlowNode(node: FlowNode, buffer: FlowBuffer, rel: string, issues: string[]): void {
  if (node.kind === 'map') {
    for (const entry of node.entries) {
      const lineNo = flowLineAtOffset(buffer, entry.keyOffset)?.lineNo ?? buffer.lines[0]?.lineNo ?? 0;
      auditUnsupportedFlowEntryTokens(entry.rawKey, entry.valueText, lineNo, rel, issues);
      if (entry.valueNode) auditUnsupportedFlowNode(entry.valueNode, buffer, rel, issues);
    }
    return;
  }
  if (node.kind === 'seq') {
    for (const item of node.items) {
      const lineNo = flowLineAtOffset(buffer, item.offset)?.lineNo ?? buffer.lines[0]?.lineNo ?? 0;
      const token = leadingAnchorOrAlias(item.valueText);
      if (token) issues.push(`${rel}:${lineNo} unsupported YAML anchor/alias token (${token})`);
      const itemTag = leadingYamlTag(item.valueText);
      if (itemTag) issues.push(`${rel}:${lineNo} unsupported YAML tag (${itemTag})`);
      if (item.valueNode) {
        auditUnsupportedFlowNode(item.valueNode, buffer, rel, issues);
        continue;
      }
      // Flow sequence entries may be implicit single-pair mappings (`[ os: &runner ubuntu, ... ]`).
      const start = item.offset;
      const end = start + item.valueText.length;
      const colon = findTopLevelColon(buffer.text, start, end);
      if (colon < 0 || !hasFlowMappingSeparator(buffer.text, colon, end)) continue;
      const rawKey = buffer.text.slice(start, colon);
      const valueRange = trimFlowRange(buffer.text, colon + 1, end);
      const valueText = buffer.text.slice(valueRange.start, valueRange.end);
      const valueLineNo = flowLineAtOffset(buffer, valueRange.start)?.lineNo ?? lineNo;
      auditUnsupportedFlowEntryTokens(rawKey, valueText, valueLineNo, rel, issues);
      if (valueText.startsWith('{') || valueText.startsWith('[')) {
        auditUnsupportedFlowNode(parseFlowNodeAt(buffer.text, valueRange.start, valueRange.end), buffer, rel, issues);
      }
    }
  }
}

function auditFlowUsesEntry(entry: FlowMapEntry, buffer: FlowBuffer, rel: string, state: WorkflowAuditState): void {
  const line = flowLineAtOffset(buffer, entry.valueOffset);
  auditUsesValue(rel, line?.lineNo ?? 0, entry.valueText, line?.comment ?? '', state);
}

function auditFlowStepNode(node: FlowNode, buffer: FlowBuffer, rel: string, state: WorkflowAuditState): void {
  if (node.kind !== 'map') return;
  for (const entry of node.entries) {
    if (entry.key === 'uses') auditFlowUsesEntry(entry, buffer, rel, state);
  }
}

function auditFlowStepsNode(node: FlowNode, buffer: FlowBuffer, rel: string, state: WorkflowAuditState): void {
  if (node.kind !== 'seq') return;
  for (const item of node.items) {
    if (item.valueNode) auditFlowStepNode(item.valueNode, buffer, rel, state);
  }
}

function auditFlowJobNode(node: FlowNode, buffer: FlowBuffer, rel: string, state: WorkflowAuditState): void {
  if (node.kind !== 'map') return;
  for (const entry of node.entries) {
    if (entry.key === 'uses') auditFlowUsesEntry(entry, buffer, rel, state);
    else if (entry.key === 'steps' && entry.valueNode) auditFlowStepsNode(entry.valueNode, buffer, rel, state);
  }
}

function auditFlowJobsNode(node: FlowNode, buffer: FlowBuffer, rel: string, state: WorkflowAuditState): void {
  if (node.kind !== 'map') return;
  for (const entry of node.entries) {
    if (entry.valueNode) auditFlowJobNode(entry.valueNode, buffer, rel, state);
  }
}

/** Audit a block `uses:` entry, resolving a continued scalar on the next deeper-indented line. */
function auditBlockUses(
  lines: WorkflowScanLine[],
  index: number,
  line: WorkflowScanLine,
  mappingIndent: number,
  rawText: string,
  rel: string,
  state: WorkflowAuditState,
): number {
  const kv = parseBlockKeyValue(rawText);
  if (!kv) {
    state.pinIssues.push(`${rel}:${line.lineNo} uses must be owner/repo[/path]@<40-hex-sha> (empty)`);
    return index;
  }
  if (kv.value !== '') {
    auditUsesValue(rel, line.lineNo, kv.rawRest, '', state);
    return index;
  }
  let next = index + 1;
  while (next < lines.length && lines[next]!.indent > mappingIndent) {
    const candidate = lines[next]!;
    const { value, comment } = splitYamlComment(candidate.raw);
    if (value.trim()) {
      const combinedComment = comment || kv.comment;
      auditUsesValue(rel, line.lineNo, `${value.trim()}${combinedComment ? ` # ${combinedComment}` : ''}`, '', state);
      return next;
    }
    next += 1;
  }
  auditUsesValue(rel, line.lineNo, '', kv.comment, state);
  return index;
}

function auditBlockWorkflow(lines: WorkflowScanLine[], rel: string, state: WorkflowAuditState): void {
  let inJobs = false;
  let jobIndent: number | undefined;
  let jobDirectIndent: number | undefined;
  let stepsIndent: number | undefined;
  let stepDashIndent: number | undefined;
  let stepDirectIndent: number | undefined;

  const resetStep = (): void => {
    stepDashIndent = undefined;
    stepDirectIndent = undefined;
  };
  const resetJob = (): void => {
    jobDirectIndent = undefined;
    stepsIndent = undefined;
    resetStep();
  };
  const openIndexAfterColon = (line: WorkflowScanLine, marker: string): number => {
    const colon = line.text.indexOf(':');
    return colon >= 0 ? line.text.indexOf(marker, colon + 1) : -1;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;

    if (line.indent === 0) {
      inJobs = false;
      jobIndent = undefined;
      resetJob();
      const kv = parseBlockKeyValue(line.raw);
      if (kv?.key === 'jobs') {
        if (kv.value.startsWith('{')) {
          const openIndex = openIndexAfterColon(line, '{');
          const buffer = openIndex >= 0 ? collectFlowBuffer(lines, index, line.text.slice(openIndex)) : undefined;
          if (buffer) {
            auditFlowJobsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
            index = buffer.lastIndex;
          }
        } else {
          const nextLine = lines[index + 1];
          if (nextLine && nextLine.indent > 0 && nextLine.text.startsWith('{')) {
            const openIndex = nextLine.text.indexOf('{');
            const buffer = collectFlowBuffer(lines, index + 1, nextLine.text.slice(openIndex));
            if (buffer) {
              auditFlowJobsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
              index = buffer.lastIndex;
            } else {
              state.pinIssues.push(`${rel}:${nextLine.lineNo} unscanned flow collection after jobs:`);
            }
          } else {
            inJobs = true;
          }
        }
      }
      continue;
    }
    if (!inJobs) continue;

    if (jobIndent === undefined) {
      jobIndent = line.indent;
      const kv = parseBlockKeyValue(line.raw);
      if (kv?.value.startsWith('{')) {
        const openIndex = openIndexAfterColon(line, '{');
        const buffer = openIndex >= 0 ? collectFlowBuffer(lines, index, line.text.slice(openIndex)) : undefined;
        if (buffer) {
          auditFlowJobNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
          index = buffer.lastIndex;
        }
      } else {
        const nextLine = lines[index + 1];
        if (kv && kv.value === '' && nextLine && nextLine.indent > line.indent && nextLine.text.startsWith('{')) {
          const openIndex = nextLine.text.indexOf('{');
          const buffer = collectFlowBuffer(lines, index + 1, nextLine.text.slice(openIndex));
          if (buffer) {
            auditFlowJobNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
            index = buffer.lastIndex;
          } else {
            state.pinIssues.push(`${rel}:${nextLine.lineNo} unscanned flow collection after job:`);
          }
        }
      }
      continue;
    }

    if (line.indent === jobIndent) {
      resetJob();
      const kv = parseBlockKeyValue(line.raw);
      if (kv?.value.startsWith('{')) {
        const openIndex = openIndexAfterColon(line, '{');
        const buffer = openIndex >= 0 ? collectFlowBuffer(lines, index, line.text.slice(openIndex)) : undefined;
        if (buffer) {
          auditFlowJobNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
          index = buffer.lastIndex;
        }
      } else {
        const nextLine = lines[index + 1];
        if (kv && kv.value === '' && nextLine && nextLine.indent > line.indent && nextLine.text.startsWith('{')) {
          const openIndex = nextLine.text.indexOf('{');
          const buffer = collectFlowBuffer(lines, index + 1, nextLine.text.slice(openIndex));
          if (buffer) {
            auditFlowJobNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
            index = buffer.lastIndex;
          } else {
            state.pinIssues.push(`${rel}:${nextLine.lineNo} unscanned flow collection after job:`);
          }
        }
      }
      continue;
    }
    if (line.indent < jobIndent) {
      resetJob();
      jobIndent = line.indent;
      continue;
    }

    if (stepsIndent !== undefined) {
      const sameIndentSequenceItem = line.indent === stepsIndent && (line.text === '-' || line.text.startsWith('- '));
      if (line.indent < stepsIndent || (line.indent === stepsIndent && !sameIndentSequenceItem)) {
        stepsIndent = undefined;
        resetStep();
      }
    }

    if (stepsIndent !== undefined) {
      if (stepDashIndent === undefined) {
        if (line.text === '-' || line.text.startsWith('- ')) stepDashIndent = line.indent;
        else continue;
      }
      if (line.indent === stepDashIndent && (line.text === '-' || line.text.startsWith('- '))) {
        stepDirectIndent = undefined;
        const stripped = stripListDash(line.text);
        const strippedRaw = stripListDash(line.raw);
        if (!stripped.content) continue;
        stepDirectIndent = line.indent + stripped.offset;
        if (stripped.content.startsWith('{')) {
          const openIndex = line.text.indexOf('{');
          const buffer = collectFlowBuffer(lines, index, line.text.slice(openIndex));
          if (buffer) {
            auditFlowStepNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
            index = buffer.lastIndex;
          }
          stepDirectIndent = undefined;
          continue;
        }
        if (stripped.content.startsWith('[')) {
          stepDirectIndent = undefined;
          continue;
        }
        const kv = parseBlockKeyValue(strippedRaw.content);
        if (kv?.key === 'uses') {
          index = auditBlockUses(lines, index, line, stepDirectIndent, strippedRaw.content, rel, state);
        }
        continue;
      }
      if (line.indent > stepDashIndent) {
        if (stepDirectIndent === undefined) stepDirectIndent = line.indent;
        if (line.indent === stepDirectIndent) {
          const kv = parseBlockKeyValue(line.raw);
          if (kv?.key === 'uses') {
            index = auditBlockUses(lines, index, line, stepDirectIndent, line.raw, rel, state);
          }
        }
      }
      continue;
    }

    if (jobDirectIndent === undefined) jobDirectIndent = line.indent;
    if (line.indent === jobDirectIndent) {
      const kv = parseBlockKeyValue(line.raw);
      if (!kv) continue;
      if (kv.key === 'uses') {
        index = auditBlockUses(lines, index, line, jobDirectIndent, line.raw, rel, state);
      } else if (kv.key === 'steps') {
        if (kv.value.startsWith('[')) {
          const openIndex = openIndexAfterColon(line, '[');
          const buffer = openIndex >= 0 ? collectFlowBuffer(lines, index, line.text.slice(openIndex)) : undefined;
          if (buffer) {
            auditFlowStepsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
            index = buffer.lastIndex;
          }
        } else {
          const nextLine = lines[index + 1];
          if (kv.value === '' && nextLine && nextLine.indent > jobIndent && nextLine.text.startsWith('[')) {
            const openIndex = nextLine.text.indexOf('[');
            const buffer = collectFlowBuffer(lines, index + 1, nextLine.text.slice(openIndex));
            if (buffer) {
              auditFlowStepsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, state);
              index = buffer.lastIndex;
            } else {
              state.pinIssues.push(`${rel}:${nextLine.lineNo} unscanned flow collection after steps:`);
            }
          } else if (kv.value.startsWith('{')) {
            state.pinIssues.push(`${rel}:${line.lineNo} unscanned flow collection for steps`);
          } else {
            stepsIndent = jobDirectIndent;
            resetStep();
          }
        }
      }
    }
  }
}

/** Audit one workflow file for action pinning and forbidden triggers. */
export function auditWorkflowText(rel: string, text: string): WorkflowAuditState {
  const state: WorkflowAuditState = { pinIssues: [], triggerIssues: [], yamlIssues: [], actionUses: 0 };
  const lines = cleanWorkflowLines(text);
  state.yamlIssues.push(...findUnsupportedYamlIssues(rel, lines));
  for (const lineNo of findForbiddenTriggers(lines)) state.triggerIssues.push(`${rel}:${lineNo}`);
  auditBlockWorkflow(lines, rel, state);
  return state;
}

const PERMISSION_ACCESS = new Set(['read', 'write', 'none']);
const TOP_LEVEL_PERMISSION_ACCESS = new Set(['read', 'none']);

interface PermissionEntry {
  scope: string;
  access: string;
  lineNo: number;
}

function checkPermissionEntries(
  rel: string,
  entries: PermissionEntry[],
  isTopLevel: boolean,
  issues: string[],
): void {
  for (const entry of entries) {
    const scope = entry.scope.trim();
    const access = unquoteYamlScalar(entry.access);
    if (!/^[a-z][a-z-]*$/.test(scope) || !PERMISSION_ACCESS.has(access)) {
      issues.push(`${rel}:${entry.lineNo} permission ${scope || '(empty)'} has invalid scope or access (${access || 'empty'})`);
      continue;
    }
    if (isTopLevel && !TOP_LEVEL_PERMISSION_ACCESS.has(access)) {
      issues.push(`${rel}:${entry.lineNo} top-level permission ${scope} must be read or none (got ${access})`);
    }
  }
}

function parsePermissionFlowEntries(inner: string, lineNo: number): PermissionEntry[] {
  const entries: PermissionEntry[] = [];
  for (const part of splitTopLevel(inner, ',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const colon = findTopLevelColon(trimmed);
    if (colon < 0) {
      // Preserve entries without `scope: access` so validation flags the missing access value.
      entries.push({ scope: unquoteYamlScalar(trimmed), access: '', lineNo });
      continue;
    }
    entries.push({
      scope: unquoteYamlScalar(trimmed.slice(0, colon)),
      access: trimmed.slice(colon + 1).trim(),
      lineNo,
    });
  }
  return entries;
}

function auditPermissionFlowMapping(
  rel: string,
  lineNo: number,
  flowText: string,
  isTopLevel: boolean,
  issues: string[],
): void {
  const text = flowText.trim();
  const close = findMatchingDelimiter(text, 0, '{', '}');
  if (close < 0) {
    issues.push(`${rel}:${lineNo} malformed permissions flow mapping`);
    return;
  }
  const inner = text.slice(1, close).trim();
  if (inner === '') return;
  checkPermissionEntries(rel, parsePermissionFlowEntries(inner, lineNo), isTopLevel, issues);
}

function classifyPermissionValue(
  rel: string,
  lineNo: number,
  rawValue: string,
  isTopLevel: boolean,
  issues: string[],
): 'block' | 'pending-flow' | 'done' {
  const value = rawValue.trim();
  if (value.startsWith('{')) {
    if (findMatchingDelimiter(value, 0, '{', '}') >= 0) {
      auditPermissionFlowMapping(rel, lineNo, value, isTopLevel, issues);
      return 'done';
    }
    return 'pending-flow';
  }
  if (value === '') return 'block';
  const scalar = unquoteYamlScalar(value);
  if (scalar === 'read-all') return 'done';
  if (scalar === 'write-all') {
    issues.push(`${rel}:${lineNo} permissions: write-all is forbidden`);
    return 'done';
  }
  issues.push(`${rel}:${lineNo} permissions must be a mapping, {}, read-all or write-all (got ${scalar || value})`);
  return 'done';
}

function collectPermissionBlockEntries(
  rel: string,
  lines: WorkflowScanLine[],
  index: number,
  line: WorkflowScanLine,
  issues: string[],
): PermissionEntry[] {
  let childIndent: number | undefined;
  const entries: PermissionEntry[] = [];
  for (let next = index + 1; next < lines.length; next += 1) {
    const child = lines[next]!;
    if (child.indent <= line.indent) break;
    if (childIndent === undefined) childIndent = child.indent;
    if (child.indent !== childIndent) continue;
    const childKv = parseBlockKeyValue(child.raw);
    if (!childKv || childKv.value === '') {
      issues.push(`${rel}:${child.lineNo} malformed permission entry`);
      continue;
    }
    entries.push({ scope: childKv.key, access: childKv.value, lineNo: child.lineNo });
  }
  return entries;
}

function auditFlowJobPermissionsNode(node: FlowNode, buffer: FlowBuffer, rel: string, issues: string[]): void {
  if (node.kind !== 'map') return;
  for (const entry of node.entries) {
    if (entry.key !== 'permissions') continue;
    const lineNo = flowLineAtOffset(buffer, entry.valueOffset)?.lineNo ?? buffer.lines[0]?.lineNo ?? 0;
    const raw = entry.valueText.trim();
    if (raw.startsWith('{')) {
      const close = findMatchingDelimiter(raw, 0, '{', '}');
      if (close < 0) {
        issues.push(`${rel}:${lineNo} malformed permissions flow mapping`);
        continue;
      }
      const inner = raw.slice(1, close).trim();
      if (inner === '') continue;
      checkPermissionEntries(rel, parsePermissionFlowEntries(inner, lineNo), false, issues);
      continue;
    }
    if (raw === '') {
      issues.push(`${rel}:${lineNo} permissions must be a mapping, {}, read-all or write-all (got empty)`);
      continue;
    }
    const scalar = unquoteYamlScalar(raw);
    if (scalar === 'read-all') continue;
    if (scalar === 'write-all') {
      issues.push(`${rel}:${lineNo} permissions: write-all is forbidden`);
      continue;
    }
    issues.push(`${rel}:${lineNo} permissions must be a mapping, {}, read-all or write-all (got ${scalar || raw})`);
  }
}

function auditFlowJobsPermissionsNode(node: FlowNode, buffer: FlowBuffer, rel: string, issues: string[]): void {
  if (node.kind !== 'map') return;
  for (const entry of node.entries) {
    if (entry.valueNode) auditFlowJobPermissionsNode(entry.valueNode, buffer, rel, issues);
  }
}

function auditFlowJobLine(
  rel: string,
  lines: WorkflowScanLine[],
  index: number,
  line: WorkflowScanLine,
  kv: ReturnType<typeof parseBlockKeyValue>,
  issues: string[],
): number {
  if (kv?.value.startsWith('{')) {
    const colon = line.text.indexOf(':');
    const open = colon >= 0 ? line.text.indexOf('{', colon + 1) : -1;
    const buffer = open >= 0 ? collectFlowBuffer(lines, index, line.text.slice(open)) : undefined;
    if (buffer) {
      auditFlowJobPermissionsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, issues);
      return buffer.lastIndex;
    }
    return index;
  }
  if (kv && kv.value === '') {
    const next = lines[index + 1];
    if (next && next.indent > line.indent && next.text.startsWith('{')) {
      const open = next.text.indexOf('{');
      const buffer = collectFlowBuffer(lines, index + 1, next.text.slice(open));
      if (buffer) {
        auditFlowJobPermissionsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, issues);
        return buffer.lastIndex;
      }
    }
  }
  return index;
}

/**
 * Audit GitHub Actions least-privilege permissions: explicit read-only top-level
 * `permissions:` is required, `write-all` is forbidden anywhere, and narrow
 * job-level write scopes are allowed (e.g. CodeQL `security-events: write`).
 * Only top-level workflow and job declarations are inspected; `permissions` keys
 * inside `env`, `with`, steps or other nested mappings are ignored.
 */
export function auditWorkflowPermissions(rel: string, text: string): string[] {
  const lines = cleanWorkflowLines(text);
  const issues: string[] = findUnsupportedYamlIssues(rel, lines);
  let topLevelFound = false;
  let inJobs = false;
  let jobIndent: number | undefined;
  let jobDirectIndent: number | undefined;

  const resetJob = (): void => {
    jobDirectIndent = undefined;
  };

  const auditPermissionDeclaration = (line: WorkflowScanLine, index: number, isTopLevel: boolean): number => {
    if (isTopLevel) {
      if (topLevelFound) issues.push(`${rel}:${line.lineNo} duplicate top-level permissions block`);
      topLevelFound = true;
    }
    const kv = parseBlockKeyValue(line.raw);
    const kind = classifyPermissionValue(rel, line.lineNo, kv?.value ?? '', isTopLevel, issues);
    if (kind === 'pending-flow') {
      const colon = line.text.indexOf(':');
      const open = colon >= 0 ? line.text.indexOf('{', colon + 1) : -1;
      const buffer = open >= 0 ? collectFlowBuffer(lines, index, line.text.slice(open)) : undefined;
      if (!buffer) {
        issues.push(`${rel}:${line.lineNo} malformed permissions flow mapping`);
        return index;
      }
      auditPermissionFlowMapping(rel, line.lineNo, buffer.text, isTopLevel, issues);
      return buffer.lastIndex;
    }
    if (kind === 'block') {
      const next = lines[index + 1];
      if (next && next.indent > line.indent && next.text.startsWith('{')) {
        const open = next.text.indexOf('{');
        const buffer = collectFlowBuffer(lines, index + 1, next.text.slice(open));
        if (!buffer) {
          issues.push(`${rel}:${next.lineNo} malformed permissions flow mapping`);
          return index;
        }
        auditPermissionFlowMapping(rel, next.lineNo, buffer.text, isTopLevel, issues);
        return buffer.lastIndex;
      }
      const entries = collectPermissionBlockEntries(rel, lines, index, line, issues);
      if (isTopLevel && entries.length === 0) issues.push(`${rel}:${line.lineNo} top-level permissions block is empty`);
      checkPermissionEntries(rel, entries, isTopLevel, issues);
    }
    return index;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.indent === 0) {
      inJobs = false;
      jobIndent = undefined;
      resetJob();
      const kv = parseBlockKeyValue(line.raw);
      if (!kv) continue;
      if (kv.key === 'jobs') {
        if (kv.value.startsWith('{')) {
          const colon = line.text.indexOf(':');
          const open = colon >= 0 ? line.text.indexOf('{', colon + 1) : -1;
          const buffer = open >= 0 ? collectFlowBuffer(lines, index, line.text.slice(open)) : undefined;
          if (buffer) {
            auditFlowJobsPermissionsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, issues);
            index = buffer.lastIndex;
          }
        } else if (kv.value === '') {
          const next = lines[index + 1];
          if (next && next.indent > 0 && next.text.startsWith('{')) {
            const open = next.text.indexOf('{');
            const buffer = collectFlowBuffer(lines, index + 1, next.text.slice(open));
            if (buffer) {
              auditFlowJobsPermissionsNode(parseFlowNodeAt(buffer.text, 0, buffer.text.length), buffer, rel, issues);
              index = buffer.lastIndex;
            }
          } else {
            inJobs = true;
          }
        }
        continue;
      }
      if (kv.key === 'permissions') index = auditPermissionDeclaration(line, index, true);
      continue;
    }
    if (!inJobs) continue;

    if (jobIndent === undefined) {
      jobIndent = line.indent;
      const kv = parseBlockKeyValue(line.raw);
      index = auditFlowJobLine(rel, lines, index, line, kv, issues);
      continue;
    }
    if (line.indent === jobIndent) {
      resetJob();
      const kv = parseBlockKeyValue(line.raw);
      index = auditFlowJobLine(rel, lines, index, line, kv, issues);
      continue;
    }
    if (line.indent < jobIndent) {
      inJobs = false;
      jobIndent = undefined;
      resetJob();
      continue;
    }
    if (jobDirectIndent === undefined) jobDirectIndent = line.indent;
    if (line.indent === jobDirectIndent) {
      const kv = parseBlockKeyValue(line.raw);
      if (kv?.key === 'permissions') index = auditPermissionDeclaration(line, index, false);
    }
  }
  if (!topLevelFound) issues.push(`${rel} missing top-level permissions`);
  return issues;
}

/**
 * Audit `.github/dependabot.yml`: version 2, npm + github-actions update entries,
 * and every entry targeting the integration branch `dev`.
 */
export function auditDependabotConfig(rel: string, text: string): string[] {
  const lines = cleanWorkflowLines(text);
  const issues: string[] = findUnsupportedYamlIssues(rel, lines);
  let version: string | undefined;
  let updatesIndex = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.indent !== 0) continue;
    const kv = parseBlockKeyValue(line.raw);
    if (!kv) continue;
    if (kv.key === 'version') version = unquoteYamlScalar(kv.value);
    if (kv.key === 'updates') {
      updatesIndex = index;
      if (kv.value !== '') issues.push(`${rel}:${line.lineNo} updates must be a block sequence`);
    }
  }
  if (version === undefined) issues.push(`${rel} missing version: 2`);
  else if (version !== '2') issues.push(`${rel} version must be 2 (got ${version})`);
  if (updatesIndex < 0) {
    issues.push(`${rel} missing top-level updates sequence`);
    return issues;
  }
  const updatesLine = lines[updatesIndex]!;
  const block: WorkflowScanLine[] = [];
  for (let next = updatesIndex + 1; next < lines.length; next += 1) {
    const line = lines[next]!;
    if (line.indent > updatesLine.indent) {
      block.push(line);
      continue;
    }
    if (line.indent === updatesLine.indent && line.text.startsWith('-')) {
      block.push(line);
      continue;
    }
    break;
  }
  if (block.length === 0) {
    issues.push(`${rel}:${updatesLine.lineNo} updates sequence is empty`);
    return issues;
  }
  const first = block[0]!;
  if (!first.text.startsWith('-')) {
    issues.push(`${rel}:${updatesLine.lineNo} updates must be a sequence of mappings`);
    return issues;
  }
  const dashIndent = first.indent;
  const ecosystems = new Set<string>();
  let current: { fields: Map<string, string>; lineNo: number; fieldIndent?: number } | undefined;
  const finishItem = (): void => {
    if (!current) return;
    const ecosystem = current.fields.get('package-ecosystem');
    if (!ecosystem) {
      issues.push(`${rel}:${current.lineNo} updates entry missing package-ecosystem`);
    } else {
      ecosystems.add(ecosystem);
    }
    const target = current.fields.get('target-branch');
    if (target === undefined) issues.push(`${rel}:${current.lineNo} updates entry ${ecosystem ?? '(unknown)'} missing target-branch: dev`);
    else if (target !== 'dev') issues.push(`${rel}:${current.lineNo} updates entry ${ecosystem ?? '(unknown)'} target-branch must be dev (got ${target})`);
    current = undefined;
  };
  for (const line of block) {
    if (line.indent === dashIndent && line.text.startsWith('-')) {
      finishItem();
      const dash = /^-\s*/.exec(line.text);
      const content = line.text.slice(dash ? dash[0].length : 1);
      const fieldIndent = content === '' ? undefined : line.indent + (dash ? dash[0].length : 1);
      current = { fields: new Map(), lineNo: line.lineNo, fieldIndent };
      const kv = parseBlockKeyValue(content);
      if (kv) current.fields.set(kv.key, unquoteYamlScalar(kv.value));
      continue;
    }
    if (line.indent <= dashIndent) {
      issues.push(`${rel}:${line.lineNo} unexpected content in updates sequence`);
      finishItem();
      continue;
    }
    if (!current) {
      issues.push(`${rel}:${line.lineNo} unexpected content in updates sequence`);
      continue;
    }
    if (current.fieldIndent !== undefined && line.indent === current.fieldIndent) {
      const kv = parseBlockKeyValue(line.raw);
      if (kv) current.fields.set(kv.key, unquoteYamlScalar(kv.value));
    } else if (current.fieldIndent === undefined && line.indent > dashIndent) {
      current.fieldIndent = line.indent;
      const kv = parseBlockKeyValue(line.raw);
      if (kv) current.fields.set(kv.key, unquoteYamlScalar(kv.value));
    }
  }
  finishItem();
  if (ecosystems.size === 0 && !issues.some((issue) => issue.includes('updates entry'))) {
    issues.push(`${rel}:${updatesLine.lineNo} updates sequence has no package-ecosystem entries`);
  }
  for (const required of ['npm', 'github-actions']) {
    if (!ecosystems.has(required)) issues.push(`${rel} missing dependabot ecosystem ${required}`);
  }
  for (const ecosystem of ecosystems) {
    if (ecosystem !== 'npm' && ecosystem !== 'github-actions' && !/^[a-z0-9-]+$/.test(ecosystem)) {
      issues.push(`${rel} invalid dependabot ecosystem ${ecosystem}`);
    }
  }
  return issues;
}
