import { ProviderRequestError } from "../provider-runtime.ts";

/** How `update_page_partial` changes a page body. */
export const partialPageModes = ["prepend", "append", "replace_section"] as const;
export type PartialPageMode = (typeof partialPageModes)[number];

export interface PartialPageEditInput {
  mode: string;
  content: string;
  heading?: string;
  /** replace_section only: keep the matched heading element and replace just the body under it. */
  keepHeading?: boolean;
}

interface HeadingSpan {
  level: number;
  text: string;
  start: number;
  end: number;
}

// `<h1>`..`<h6>` with optional attributes; `<h1/>` (self-closing) and `<hr>` do not match.
const headingPattern = /<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1\s*>/gi;
// Tags, skipping CDATA sections and comments. Group 1: closing slash, 2: name, 4: self-closing slash.
const tagPattern =
  /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^'">/]|\/(?!>))*)(\/?)>/g;
const voidTags = new Set(["br", "hr", "img", "meta", "input", "col", "wbr"]);
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/**
 * Check the inputs of a partial edit before any request is sent. Throws a 400 for an unknown
 * mode, a blank content, a missing heading in replace_section, or content with unbalanced tags.
 */
export function assertPartialPageInput(mode: string, content: string, heading: string | undefined): void {
  if (!(partialPageModes as readonly string[]).includes(mode)) {
    throw new ProviderRequestError(400, `mode must be one of ${partialPageModes.join(", ")}`);
  }
  if (mode === "replace_section" && normalizeText(heading ?? "") === "") {
    throw new ProviderRequestError(400, "heading is required for replace_section");
  }
  if (!isBalancedFragment(content)) {
    throw new ProviderRequestError(400, "content must be a well-formed Confluence storage XHTML fragment");
  }
}

/**
 * Apply a partial edit to a storage-format body string. Everything outside the edited range is
 * kept byte-identical. For replace_section the range runs from the matched heading (inclusive) to
 * the next heading of the same or higher level, or to the end of the body; the content replaces
 * that whole range, so it should include the heading element itself.
 */
export function applyPartialPageEdit(storage: string, input: PartialPageEditInput): string {
  assertPartialPageInput(input.mode, input.content, input.heading);
  if (input.mode === "prepend") {
    return input.content + storage;
  }
  if (input.mode === "append") {
    return storage + input.content;
  }

  const wanted = normalizeText(input.heading ?? "");
  const headings = findHeadings(storage);
  const matches = headings.filter((heading) => heading.text === wanted);
  if (matches.length === 0) {
    throw new ProviderRequestError(400, `No heading "${wanted}" was found on the page; no changes were made.`);
  }
  if (matches.length > 1) {
    throw new ProviderRequestError(
      400,
      `${matches.length} headings "${wanted}" were found on the page, so the section is ambiguous; no changes were made.`,
    );
  }

  const target = matches[0]!;
  const end = sectionEnd(storage, headings, target);
  if (!isBalancedFragment(storage.slice(input.keepHeading === true ? target.end : target.start, end))) {
    throw new ProviderRequestError(
      400,
      `The section under heading "${wanted}" ends inside a Confluence structured element; edit it in Confluence. No changes were made.`,
    );
  }
  const from = input.keepHeading === true ? target.end : target.start;
  return storage.slice(0, from) + input.content + storage.slice(end);
}

function findHeadings(storage: string): HeadingSpan[] {
  return [...storage.matchAll(headingPattern)].map((match) => {
    const start = match.index ?? 0;
    return {
      level: Number(match[1]),
      text: normalizeText(decodeEntities(match[2]!.replace(/<[^>]*>/g, ""))),
      start,
      end: start + match[0].length,
    };
  });
}

function sectionEnd(storage: string, headings: HeadingSpan[], target: HeadingSpan): number {
  const next = headings.find((heading) => heading.start >= target.end && heading.level <= target.level);
  return next?.start ?? storage.length;
}

/** True when every start tag in the fragment is closed by its matching end tag, in order. */
function isBalancedFragment(fragment: string): boolean {
  const open: string[] = [];
  for (const match of fragment.matchAll(tagPattern)) {
    if (match[0].startsWith("<!")) {
      continue;
    }
    const name = match[2]!.toLowerCase();
    if (match[1] === "/") {
      if (open.pop() !== name) {
        return false;
      }
      continue;
    }
    if (match[4] === "/" || voidTags.has(name)) {
      continue;
    }
    open.push(name);
  }
  return open.length === 0;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function decodeEntities(value: string): string {
  return value.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith("#")) {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entities[name.toLowerCase()] ?? whole;
  });
}
