import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { NextResponse } from "next/server";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { getProjectTrustStatus } from "@/lib/project-trust";

export const runtime = "nodejs";

function resolvePythonBin() {
  if (process.env.LOCAL_SUMO_PYTHON && existsSync(process.env.LOCAL_SUMO_PYTHON)) {
    return process.env.LOCAL_SUMO_PYTHON;
  }
  if (process.env.SIMTREND_PYTHON && existsSync(process.env.SIMTREND_PYTHON)) {
    return process.env.SIMTREND_PYTHON;
  }
  return process.env.SIMTREND_PYTHON || "python";
}

export async function POST(request: Request) {
  if (!getProjectTrustStatus(process.cwd(), getAgentDir()).trusted) {
    return NextResponse.json(
      { ok: false, error: "请先在 Traffic Pi 中信任当前项目后再运行局部 SUMO 筛选。" },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return NextResponse.json({ ok: false, error: "请求体必须是 JSON 对象。" }, { status: 400 });
    }
    body = value as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "请求体不是合法 JSON。" }, { status: 400 });
  }

  const subnetwork = body.subnetwork as Record<string, unknown> | undefined;
  if (!subnetwork || !Array.isArray(subnetwork.nodes) || !Array.isArray(subnetwork.roads)) {
    return NextResponse.json({ ok: false, error: "缺少局部子网拓扑数据。" }, { status: 400 });
  }

  const screenerPath = resolve(process.cwd(), "integrations/local_sumo/screener.py");
  if (!existsSync(screenerPath)) {
    return NextResponse.json({ ok: false, error: "找不到局部 SUMO 筛选器脚本。" }, { status: 500 });
  }

  const pythonBin = resolvePythonBin();
  return new Promise<NextResponse>((done) => {
    const child = spawn(pythonBin, [screenerPath], {
      cwd: resolve(process.cwd(), "integrations/local_sumo"),
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      done(
        NextResponse.json(
          { ok: false, error: "局部 SUMO 筛选超时（超过 45 秒）。" },
          { status: 504 },
        ),
      );
    }, 45000);

    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 32 * 1024 * 1024) {
        child.kill();
        clearTimeout(timer);
        done(NextResponse.json({ ok: false, error: "筛选返回数据过大。" }, { status: 500 }));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      done(
        NextResponse.json(
          {
            ok: false,
            error: `无法启动 SUMO Python 环境（${pythonBin}）：${err.message}。请检查 .env.local 中的 LOCAL_SUMO_PYTHON 或 SIMTREND_PYTHON。`,
          },
          { status: 500 },
        ),
      );
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      try {
        const parsed = JSON.parse(stdout) as Record<string, unknown>;
        if (code !== 0 || parsed.ok === false) {
          done(
            NextResponse.json(
              { ok: false, error: String(parsed.error || stderr || "局部 SUMO 筛选失败") },
              { status: 500 },
            ),
          );
          return;
        }
        done(NextResponse.json(parsed));
      } catch {
        done(
          NextResponse.json(
            {
              ok: false,
              error: `局部 SUMO 输出解析失败（退出码 ${code}）：${stderr.trim() || "请确认已安装 eclipse-sumo 与 libsumo"}`,
            },
            { status: 500 },
          ),
        );
      }
    });

    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(body));
  });
}
