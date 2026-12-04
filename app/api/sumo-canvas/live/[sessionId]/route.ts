import { NextResponse } from "next/server";
import { getSumoLiveSession } from "@/lib/sumo-live-manager";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await context.params;
  const session = getSumoLiveSession(sessionId);
  if (!session) {
    return NextResponse.json({ ok: false, error: "实时步进会话不存在或已过期。" }, { status: 404 });
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let keepAlive: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // stream closed
        }
      };

      unsubscribe = session.subscribe((event) => {
        send(event);
        if (event.type === "stopped") {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      });

      keepAlive = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": keep-alive\n\n"));
        } catch {
          if (keepAlive) clearInterval(keepAlive);
        }
      }, 15000);

      request.signal.addEventListener("abort", () => {
        if (keepAlive) clearInterval(keepAlive);
        unsubscribe?.();
      });
    },
    cancel() {
      if (keepAlive) clearInterval(keepAlive);
      unsubscribe?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}

export async function POST(
  request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await context.params;
  const session = getSumoLiveSession(sessionId);
  if (!session) {
    return NextResponse.json({ ok: false, error: "实时步进会话不存在或已过期。" }, { status: 404 });
  }

  let body: { action?: string; steps?: number; speed?: number };
  try {
    body = (await request.json()) as { action?: string; steps?: number; speed?: number };
  } catch {
    return NextResponse.json({ ok: false, error: "无效 JSON 请求体。" }, { status: 400 });
  }

  try {
    switch (body.action) {
      case "play":
        session.play();
        return NextResponse.json({ ok: true });
      case "pause":
        session.pause();
        return NextResponse.json({ ok: true });
      case "step": {
        const res = await session.step(body.steps ?? 1);
        return NextResponse.json({ ok: true, ...res });
      }
      case "set_speed":
        session.setSpeed(Number(body.speed ?? 1));
        return NextResponse.json({ ok: true });
      case "stop":
        await session.stop();
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ ok: false, error: `未知指令: ${String(body.action)}` }, { status: 400 });
    }
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await context.params;
  const session = getSumoLiveSession(sessionId);
  if (session) {
    await session.stop();
  }
  return NextResponse.json({ ok: true });
}
