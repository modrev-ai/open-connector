import type { ProviderFetch } from "../provider-runtime.ts";

import { describe, expect, it } from "vitest";
import { confluenceActionHandlers } from "./runtime.ts";
import { applyPartialPageEdit } from "./storage-edit.ts";

const original = [
  '<p class="intro">  Intro   text.  </p>',
  '<h2 data-x="1">Alpha</h2>',
  "<p>a1 &amp; <strong>bold</strong></p>",
  "<h3>Sub</h3>",
  "<p>a2</p>",
  "<h2>Beta</h2>",
  "<p>b1</p>",
].join("");

/** A fake Confluence: serves one page on GET and records every PUT body. */
function fakeConfluence(storage: string, versionNumber = 3) {
  const calls: Array<{ method: string; url: URL; body?: Record<string, unknown> }> = [];
  const fetcher: ProviderFetch = async (input, init) => {
    const url = new URL(input.toString());
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
    calls.push({ method, url, body });
    if (method === "GET") {
      return Response.json({
        id: "14483460",
        status: "current",
        title: "Seeded page",
        spaceId: "space-1",
        parentId: null,
        createdAt: "2026-09-09T00:00:00.000Z",
        version: { number: versionNumber, minorEdit: false },
        body: { storage: { representation: "storage", value: storage } },
      });
    }
    return Response.json({ id: "14483460", status: "current", title: "Seeded page", spaceId: "space-1" });
  };
  const context = {
    baseUrl: "https://api.atlassian.com/ex/confluence/cloud-123/wiki/api/v2",
    restApiBaseUrl: "https://api.atlassian.com/ex/confluence/cloud-123/wiki/rest/api",
    auth: { type: "oauth2" as const, accessToken: "confluence-oauth-token", tokenType: "Bearer" },
    fetcher,
  };
  return { calls, context, puts: () => calls.filter((call) => call.method === "PUT") };
}

function putValue(puts: Array<{ body?: Record<string, unknown> }>): string {
  const body = puts[0]?.body as { body: { value: string } };
  return body.body.value;
}

describe("Confluence update_page_partial", () => {
  it("prepends the fragment at the start of the body and PUTs version + 1 with title and status kept", async () => {
    const fake = fakeConfluence(original);
    const fragment = "<p>New top.</p>";
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "prepend", content: fragment, versionMessage: "partial" },
      fake.context,
    );

    expect(fake.puts()).toHaveLength(1);
    expect(fake.calls[0]?.url.pathname).toBe("/ex/confluence/cloud-123/wiki/api/v2/pages/14483460");
    expect(fake.calls[0]?.url.searchParams.get("body-format")).toBe("storage");
    expect(putValue(fake.puts())).toBe(fragment + original);
    expect(fake.puts()[0]?.body).toEqual({
      id: "14483460",
      status: "current",
      title: "Seeded page",
      body: { representation: "storage", value: fragment + original },
      version: { number: 4, message: "partial" },
    });
    expect(fake.puts()[0]?.url.pathname).toBe("/ex/confluence/cloud-123/wiki/api/v2/pages/14483460");
  });

  it("appends the fragment at the end of the body", async () => {
    const fake = fakeConfluence(original);
    const fragment = "<h2>Gamma</h2><p>g1</p>";
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "append", content: fragment },
      fake.context,
    );

    expect(putValue(fake.puts())).toBe(original + fragment);
    expect(fake.puts()[0]?.body).toMatchObject({ version: { number: 4 } });
    expect(fake.puts()[0]?.body).not.toHaveProperty("version.message");
  });

  it("replaces a section up to the next heading of the same level, keeping its sub-section, and leaves the rest byte-identical", async () => {
    const fake = fakeConfluence(original);
    const replacement = '<h2 data-x="1">Alpha</h2><p>rewritten</p>';
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "replace_section", heading: "Alpha", content: replacement },
      fake.context,
    );

    const before = original.slice(0, original.indexOf('<h2 data-x="1">Alpha</h2>'));
    const after = original.slice(original.indexOf("<h2>Beta</h2>"));
    const value = putValue(fake.puts());
    expect(value).toBe(before + replacement + after);
    expect(value.startsWith(before)).toBe(true);
    expect(value.endsWith(after)).toBe(true);
    expect(value).not.toContain("a2");
    expect(value).toContain("<h2>Beta</h2><p>b1</p>");
    expect(fake.puts()[0]?.body).toMatchObject({ version: { number: 4 } });
  });

  it("keep_heading keeps the heading element and replaces only the body under it", async () => {
    const fake = fakeConfluence(original);
    await confluenceActionHandlers.update_page_partial(
      {
        pageId: "14483460",
        mode: "replace_section",
        heading: "Alpha",
        content: "<p>dated status</p>",
        keep_heading: true,
      },
      fake.context,
    );
    const head = original.slice(0, original.indexOf("<p>a1"));
    const after = original.slice(original.indexOf("<h2>Beta</h2>"));
    expect(putValue(fake.puts())).toBe(head + "<p>dated status</p>" + after);
    expect(putValue(fake.puts())).toContain('<h2 data-x="1">Alpha</h2>');
  });

  it("keep_heading false (or absent) still replaces the heading too", async () => {
    const fake = fakeConfluence(original);
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "replace_section", heading: "Beta", content: "<p>x</p>", keep_heading: false },
      fake.context,
    );
    expect(putValue(fake.puts())).not.toContain("Beta");
  });

  it("keep_heading with a missing heading sends no PUT", async () => {
    const fake = fakeConfluence(original);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "replace_section", heading: "Nope", content: "<p>x</p>", keep_heading: true },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(fake.puts()).toHaveLength(0);
  });

  it("ends a lower-level section at the next heading of the same or higher level", async () => {
    const fake = fakeConfluence(original);
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "replace_section", heading: "Sub", content: "<h3>Sub</h3><p>new</p>" },
      fake.context,
    );

    expect(putValue(fake.puts())).toBe(original.replace("<h3>Sub</h3><p>a2</p>", "<h3>Sub</h3><p>new</p>"));
  });

  it("replaces the section to the end of the body when no later heading exists", async () => {
    const fake = fakeConfluence(original);
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "replace_section", heading: "Beta", content: "<h2>Beta</h2><p>only</p>" },
      fake.context,
    );

    expect(putValue(fake.puts())).toBe(
      original.slice(0, original.indexOf("<h2>Beta</h2>")) + "<h2>Beta</h2><p>only</p>",
    );
  });

  it("matches heading text with entities decoded and whitespace normalized", async () => {
    const storage = "<h2>Tom &amp;  Jerry</h2><p>x</p>";
    const fake = fakeConfluence(storage);
    await confluenceActionHandlers.update_page_partial(
      { pageId: "14483460", mode: "replace_section", heading: "Tom & Jerry", content: "<h2>Tom &amp; Jerry</h2>" },
      fake.context,
    );

    expect(putValue(fake.puts())).toBe("<h2>Tom &amp; Jerry</h2>");
  });

  it("returns a clear error and sends no PUT when the heading is missing", async () => {
    const fake = fakeConfluence(original);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "replace_section", heading: "Missing", content: "<h2>Missing</h2>" },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining('No heading "Missing"') });
    expect(fake.puts()).toEqual([]);
  });

  it("refuses an ambiguous duplicate heading and sends no PUT", async () => {
    const storage = "<h2>Dup</h2><p>1</p><h2>Dup</h2><p>2</p>";
    const fake = fakeConfluence(storage);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "replace_section", heading: "Dup", content: "<h2>Dup</h2>" },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("ambiguous") });
    expect(fake.puts()).toEqual([]);
  });

  it("requires a heading for replace_section and sends no PUT without one", async () => {
    const fake = fakeConfluence(original);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "replace_section", content: "<p>x</p>" },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400, message: "heading is required for replace_section" });
    expect(fake.puts()).toEqual([]);
  });

  it("refuses malformed content and sends no PUT", async () => {
    const fake = fakeConfluence(original);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "append", content: "<p>unclosed" },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("well-formed") });
    expect(fake.puts()).toEqual([]);
  });

  it("refuses a section that would cut through a structured macro and sends no PUT", async () => {
    const storage =
      '<ac:structured-macro ac:name="info"><ac:rich-text-body><h2>In</h2><p>x</p></ac:rich-text-body></ac:structured-macro><h2>Out</h2><p>y</p>';
    const fake = fakeConfluence(storage);
    await expect(
      confluenceActionHandlers.update_page_partial(
        { pageId: "14483460", mode: "replace_section", heading: "In", content: "<h2>In</h2>" },
        fake.context,
      ),
    ).rejects.toMatchObject({ status: 400, message: expect.stringContaining("structured element") });
    expect(fake.puts()).toEqual([]);
  });

  it("leaves everything outside the edited range byte-identical, including self-closing and CDATA content", () => {
    const storage =
      '<p>keep <br/> this</p><ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[<h2>Fake</h2>]]></ac:plain-text-body></ac:structured-macro><h2>Target</h2><ri:page ri:content-title="X" /><p>end</p>';
    const edited = applyPartialPageEdit(storage, {
      mode: "replace_section",
      heading: "Target",
      content: "<h2>Target</h2><p>new</p>",
    });
    expect(edited).toBe(
      '<p>keep <br/> this</p><ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[<h2>Fake</h2>]]></ac:plain-text-body></ac:structured-macro><h2>Target</h2><p>new</p>',
    );
  });
});
