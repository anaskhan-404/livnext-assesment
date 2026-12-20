import { PDFArray, PDFDocument, PDFHexString, PDFName, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import type { Citation, PublishedClaim } from "../../lib/contracts";

interface ReportContent {
  businessName: string;
  locationName: string | null;
  publishedAt: Date;
  claims: PublishedClaim[];
}

function encodable(value: string, font: PDFFont) {
  return Array.from(value.replace(/\s+/gu, " ").normalize("NFC"), (character) => {
    try {
      font.encodeText(character);
      return character;
    } catch {
      const code = character.codePointAt(0)?.toString(16).toUpperCase();
      return `[U+${code}]`;
    }
  }).join("");
}

function wrap(value: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of encodable(value, font).split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const character of word) {
      if (font.widthOfTextAtSize(line + character, size) > width) {
        lines.push(line);
        line = "";
      }
      line += character;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export async function renderReport(content: ReportContent): Promise<Buffer> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.setTitle(`${content.businessName} | Business Research`);
  pdf.setCreator("Livnext");
  pdf.setCreationDate(content.publishedAt);
  pdf.setModificationDate(content.publishedAt);
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const margin = 54;
  const pageSize: [number, number] = [612, 792];
  const width = pageSize[0] - 2 * margin;
  const primary = rgb(0.09, 0.15, 0.2);
  const muted = rgb(0.33, 0.38, 0.42);
  const hyperlink = rgb(0.08, 0.3, 0.6);
  let page = pdf.addPage(pageSize);
  let y = pageSize[1] - margin;

  function addLink(url: string, textWidth: number) {
    const annotation = pdf.context.obj({
      Type: "Annot",
      Subtype: "Link",
      Rect: [margin, y - 2, margin + textWidth, y + 11],
      Border: [0, 0, 0],
      A: { Type: "Action", S: "URI", URI: PDFHexString.of(Buffer.from(url, "utf8").toString("hex")) },
    });
    const reference = pdf.context.register(annotation);
    let annotations = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annotations) {
      annotations = pdf.context.obj([]);
      page.node.set(PDFName.of("Annots"), annotations);
    }
    annotations.push(reference);
  }

  function draw(value: string, options: { font?: PDFFont; size?: number; muted?: boolean; url?: string } = {}) {
    const { font = regular, size = 11, url } = options;
    const lines = wrap(value, font, size, width);
    for (const line of lines) {
      if (y < margin + 12) {
        page = pdf.addPage(pageSize);
        y = pageSize[1] - margin;
      }
      page.drawText(line, { x: margin, y, font, size, color: url ? hyperlink : options.muted ? muted : primary });
      if (url) addLink(url, font.widthOfTextAtSize(line, size));
      y -= size + 5;
    }
  }

  draw("LIVNEXT BUSINESS RESEARCH", { font: bold, size: 10, muted: true });
  y -= 8;
  draw(content.businessName, { font: bold, size: 26 });
  if (content.locationName) draw(content.locationName, { size: 14 });
  draw(`Published ${content.publishedAt.toISOString().slice(0, 10)} (UTC)`, { muted: true });
  y -= 15;

  const sources = new Map<string, { number: number; citation: Citation }>();
  for (const claim of content.claims) {
    const references = claim.citations.map((citation) => {
      const existing = sources.get(citation.sourceId);
      if (existing) return existing.number;
      const number = sources.size + 1;
      sources.set(citation.sourceId, { number, citation });
      return number;
    });
    const kind = claim.kind.replace(/[_-]+/g, " ");
    draw(claim.status === "conflicting" ? `${kind} (unresolved conflict)` : kind, { font: bold });
    draw(`${claim.statement} ${references.map((number) => `[${number}]`).join(" ")}`);
    y -= 8;
  }

  draw("Sources", { font: bold, size: 16 });
  for (const { number, citation } of sources.values()) {
    draw(`[${number}] ${citation.title}`, { url: citation.url });
    const observed = citation.observedAt ? ` | Observed ${citation.observedAt.slice(0, 10)}` : "";
    draw(`${citation.kind} | Retrieved ${citation.retrievedAt.slice(0, 10)}${observed}`, { size: 9, muted: true });
    y -= 5;
  }

  const pages = pdf.getPages();
  pages.forEach((reportPage, index) => {
    reportPage.drawText(`${index + 1} / ${pages.length}`, { x: 524, y: 32, size: 9, font: regular, color: muted });
  });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
