import { agendaDates, agendaPlace, agendaText, agendaTitle, type AgendaBrevet } from "../shared/agenda.js";

const escapeText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n").replace(/\r/g, "");

// RFC 5545 : 75 octets par ligne au plus, sans couper un caractère accentué.
function fold(line: string): string {
  let out = "";
  let size = 0;
  for (const c of line) {
    const n = Buffer.byteLength(c);
    if (size + n > 74) {
      out += "\r\n ";
      size = 1;
    }
    out += c;
    size += n;
  }
  return out;
}

export function buildIcs(brevets: AgendaBrevet[], opts: { name?: string; now?: Date } = {}): string {
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]|\.\d+/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//PBP 2027//Brevets//FR", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  if (opts.name) lines.push(`NAME:${escapeText(opts.name)}`, `X-WR-CALNAME:${escapeText(opts.name)}`, "REFRESH-INTERVAL;VALUE=DURATION:PT6H", "X-PUBLISHED-TTL:PT6H");
  for (const b of brevets) {
    const { start, end } = agendaDates(b);
    lines.push(
      "BEGIN:VEVENT",
      `UID:brm-${b.id}@pbp2027`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      `SUMMARY:${escapeText(agendaTitle(b))}`,
      `LOCATION:${escapeText(agendaPlace(b))}`,
      `DESCRIPTION:${escapeText(agendaText(b))}`,
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeText(`Demain : ${agendaTitle(b)}`)}`,
      "TRIGGER:-PT6H", // la veille à 18 h
      "END:VALARM",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
