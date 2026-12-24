// Which of Wikidata's film images Request a Movie may show, and the credit each needs. Wikidata
// points to files on Wikimedia Commons, each under its own license.
import type { IndexImage } from "./film-index.ts";
import { htmlToText } from "./text.ts";

/** A file's details from Commons' API (prop=imageinfo|categories). */
export type CommonsFile = {
  title: string;
  categories?: { title: string }[];
  imageinfo?: {
    thumburl?: string;
    descriptionurl?: string;
    extmetadata?: Record<string, { value: unknown } | undefined>;
  }[];
};

/** Licenses that allow commercial use and that the app can meet with a credit line and a link. */
const OPEN_LICENSE = /^(public domain|pdm|cc0|cc by(-sa)? \d)/i;
/** Wikidata's plain "image" is often a photo of the cast or a filming location; these are the film itself. */
const FILM_ART = /poster|lobby card|title card|title frame|trailer|film still|movie still|screenshot|logo/i;

const plain = (html: unknown) => (typeof html === "string" ? htmlToText(html).replace(/\s+/g, " ").trim() : "");
const shorten = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The image and its credit, or null when its license isn't clearly open or it isn't art from the film. */
export function filmImage(file: CommonsFile, { isPoster }: { isPoster: boolean }): IndexImage | null {
  const info = file.imageinfo?.[0];
  if (!info?.thumburl || !info.descriptionurl) return null;
  const meta = (key: string) => plain(info.extmetadata?.[key]?.value);
  const license = meta("LicenseShortName");
  if (!OPEN_LICENSE.test(license)) return null;
  if (/personality/i.test(meta("Restrictions"))) return null;
  if (!isPoster && ![file.title, ...(file.categories ?? []).map((c) => c.title)].some((name) => FILM_ART.test(name))) return null;
  const author = shorten(meta("Attribution") || meta("Artist"));
  const needsCredit = /^cc by/i.test(license);
  if (needsCredit && !author) return null;
  // Commons adds tracking to the address; the image is the same without it.
  return { url: info.thumburl.split("?")[0]!, credit: needsCredit ? `${author}, ${license}` : license, page: info.descriptionurl };
}
