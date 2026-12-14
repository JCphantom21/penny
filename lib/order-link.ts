// Parse only an explicitly labelled anchor; never execute or render inbound HTML.
function decode(s: string) {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (_, n: string) =>
      String.fromCodePoint(
        n[0].toLowerCase() === "x" ? parseInt(n.slice(1), 16) : parseInt(n, 10),
      ),
    );
}
export function extractDigitalCardLink(html: string) {
  const links = new Set<string>();
  for (const match of html.matchAll(/<a\b([^>]+)>([\s\S]*?)<\/a\s*>/gi)) {
    const label = decode(match[2].replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (!/^view digital cards?$/i.test(label)) continue;
    const href = match[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (!href) continue;
    const u = new URL(decode(href[1] ?? href[2]));
    if (u.protocol === "http:" && u.hostname === "link.memberedelivery.com")
      u.protocol = "https:";
    if (u.protocol !== "https:" || u.username || u.password || u.port)
      throw Error("The selected email contains an unsupported card link.");
    links.add(u.toString());
  }
  if (links.size !== 1)
    throw Error(
      "Expected one unambiguous View Digital Card link in the selected email.",
    );
  return [...links][0];
}
