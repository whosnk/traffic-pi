import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function GET() {
  const root = join(process.cwd(), "data", "highway", "xinlian");
  try {
    const [network, nodes, edges, mapping] = await Promise.all([
      readFile(join(root, "sumo", "xinlian.net.xml"), "utf8"),
      readFile(join(root, "topology", "nodes.json"), "utf8"),
      readFile(join(root, "topology", "edges.json"), "utf8"),
      readFile(join(root, "mapping", "road_mapping.json"), "utf8"),
    ]);
    return Response.json({ network, nodes: JSON.parse(nodes), edges: JSON.parse(edges), mapping: JSON.parse(mapping) }, {
      headers: { "Cache-Control": "no-cache" },
    });
  } catch (error) {
    console.error("Unable to load Xinlian SUMO topology", error);
    return Response.json({ error: "新联枢纽建模路网数据暂不可用" }, { status: 500 });
  }
}
