// Only a visible, unchecked human-verification checkbox is eligible for one click.
// Puzzles and access prohibitions always require manual review.
export function securityCheckboxTarget(text: string): string | null {
  if (
    /access denied|automated access.{0,60}(prohibited|not permitted|not allowed)|automation.{0,50}prohibited|(?:select|choose|click).{0,40}(?:images|squares|tiles)|drag.{0,30}(?:piece|puzzle)|solve.{0,30}puzzle/i.test(
      text,
    )
  )
    return null;
  const lines = text
    .split("\n")
    .filter((line) => line.trim() && !/^[-\s]*<\/[a-z][\w-]*>\s*$/i.test(line));
  const candidates = lines.filter(
    (line, index) =>
      /checkbox/i.test(line) &&
      /I am human|I'm not a robot/i.test(
        line + " " + (lines[index - 1] ?? ""),
      ) &&
      !/(?:aria.checked|checked)=["']?true|checked="checked"/i.test(line),
  );
  if (candidates.length !== 1) return null;
  return candidates[0].trim().match(/^([A-Z]\d+)\[:\]/)?.[1] ?? null;
}

export function deliveryConfirmation(section: string): string {
  return (
    section.match(/Emailed to\s+[^\s<>]+\s+on\s+\d{2}\/\d{2}\/\d{4}/i)?.[0] ??
    "not previously emailed"
  );
}
