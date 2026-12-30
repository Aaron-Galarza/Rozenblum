import { unstable_cache } from "next/cache";
import { INSTITUTIONAL } from "../../lib/institutional";

const entities: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

function decode(value = "") {
  return value.replace(/&(amp|quot|apos|lt|gt|#x[\da-f]+|#\d+);/gi, (_, key: string) => {
    if (key in entities) return entities[key];
    const code = Number(key.slice(1).replace(/^x/i, "0x"));
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  }).trim();
}

// Only cache the extracted public fields. Each source refreshes independently.
function preview<T>(url: string, parse: (html: string) => T) {
  return unstable_cache(async () => {
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Perfil no disponible");
    return parse(await response.text());
  }, [url], { revalidate: 6 * 3600 });
}

function profile(html: string, domain: string) {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? [];
  const field = (key: string) => decode(tags.find(tag =>
    tag.includes('property="' + key + '"') || tag.includes('name="' + key + '"')
  )?.match(/\bcontent="([^"]*)"/i)?.[1]);
  const photo = new URL(field("og:image"));
  if (photo.protocol !== "https:" || !photo.hostname.endsWith("." + domain)) {
    throw new Error("Foto no disponible");
  }
  return { photo: photo.href, name: field("og:title") };
}

const facebook = preview(INSTITUTIONAL.facebookHref, html => {
  const { photo, name } = profile(html, "fbcdn.net");
  return { photo, name };
});

const youtube = preview(INSTITUTIONAL.youtubeHref + "?hl=en", html => {
  const { photo, name } = profile(html, "googleusercontent.com");
  const stats = html.match(/"accessibilityLabel":"([\d.,]+)( thousand| million)? subscribers?, ([\d,]+) videos?"/);
  const subscribers = stats && stats[1].replace(".", ",") + (stats[2] === " thousand" ? " mil" : stats[2] ? " M" : "");
  return { photo, name, subscribers, videos: stats?.[3].replaceAll(",", ".") };
});

const uploads = preview("https://www.youtube.com/feeds/videos.xml?channel_id=UCOODiKEAKzZJrS5LKB8aHZQ", xml => {
  const videos = xml.split("<entry>").slice(1, 4).flatMap(entry => {
    const id = entry.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/)?.[1];
    const title = decode(entry.match(/<title>([^<]+)<\/title>/)?.[1]);
    return id && title ? [{ id, title }] : [];
  });
  if (!videos.length) throw new Error("Videos no disponibles");
  return videos;
});

export async function GET() {
  const [fb, yt, videos] = await Promise.all([
    facebook().catch(() => null),
    youtube().catch(() => null), uploads().catch(() => []),
  ]);
  return Response.json({ fb, yt, videos }, {
    headers: { "Cache-Control": "public, max-age=300, s-maxage=900, stale-while-revalidate=600" },
  });
}

export type SocialPreview = {
  fb: Awaited<ReturnType<typeof facebook>> | null;
  yt: Awaited<ReturnType<typeof youtube>> | null;
  videos: Awaited<ReturnType<typeof uploads>>;
};
