import { AsyncLocalStorage } from "node:async_hooks";

export type SiteLang = "zh" | "en";
export const SITE_LANG_COOKIE = "inkwell_lang";

const langStore = new AsyncLocalStorage<SiteLang>();

export function normalizeSiteLang(value: unknown): SiteLang | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "zh" || normalized.startsWith("zh-")) return "zh";
  if (normalized === "en" || normalized.startsWith("en-")) return "en";
  return null;
}

export function withSiteLang<T>(lang: SiteLang, run: () => T): T {
  return langStore.run(lang, run);
}

export function siteLang(): SiteLang {
  return langStore.getStore() ?? "zh";
}

export function siteText(zh: string, en: string): string {
  return siteLang() === "en" ? en : zh;
}

export function detectSiteLang(acceptLanguage: string | undefined): SiteLang {
  if (!acceptLanguage) return "zh";
  const entries = acceptLanguage.split(",").map((raw, index) => {
    const [tag, ...params] = raw.trim().split(";");
    let quality = 1;
    for (const param of params) {
      const match = /^q=(0(?:\.\d+)?|1(?:\.0+)?)$/i.exec(param.trim());
      if (match) quality = Number(match[1]);
    }
    return { tag: (tag ?? "").trim().toLowerCase(), quality, index };
  }).filter((entry) => entry.tag && entry.quality > 0)
    .sort((a, b) => b.quality - a.quality || a.index - b.index);
  for (const entry of entries) {
    if (entry.tag === "zh" || entry.tag.startsWith("zh-")) return "zh";
    if (entry.tag === "en" || entry.tag.startsWith("en-")) return "en";
  }
  return "zh";
}

export function resolveSiteLang(input: {
  query?: string;
  cookie?: string;
  acceptLanguage?: string;
}): { lang: SiteLang; cache: boolean } {
  const fromQuery = normalizeSiteLang(input.query);
  if (fromQuery) return { lang: fromQuery, cache: true };
  const fromCookie = normalizeSiteLang(input.cookie);
  if (fromCookie) return { lang: fromCookie, cache: false };
  return { lang: detectSiteLang(input.acceptLanguage), cache: true };
}

export function siteLangCookie(lang: SiteLang, secure: boolean): string {
  const parts = [
    `${SITE_LANG_COOKIE}=${lang}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=31536000",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}
