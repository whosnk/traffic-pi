import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function GET() {
  try {
    const image = await readFile(join(process.cwd(), "data", "highway", "xinlian", "gis", "land-cover.webp"));
    return new Response(new Uint8Array(image), {
      headers: { "Content-Type": "image/webp", "Cache-Control": "no-cache" },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}
