import { NextResponse } from "next/server";
import { reportDocs } from "@/lib/engineBridge";

// 없으면 next build가 빌드 시점의 응답으로 고정해버린다
export const dynamic = "force-dynamic";

/**
 * 사람이 읽는 문서: /api/doc/plan · design · report · usage · issues
 * - 기본: 새 탭에서 보는 HTML (위쪽에 HTML 저장 · MD 저장 · 인쇄 막대)
 * - ?format=html&download=1 : 막대 없는 HTML 파일로 저장
 * - ?format=md : Markdown 파일로 저장
 */
export async function GET(req: Request, { params }: { params: { kind: string } }) {
  const kind = params.kind;
  if (!reportDocs.KINDS.includes(kind)) return NextResponse.json({ error: "알 수 없는 문서입니다." }, { status: 404 });
  const doc = reportDocs.buildDoc(kind);
  if (!doc) {
    return new NextResponse("<!DOCTYPE html><meta charset='utf-8'><p style='font-family:sans-serif'>아직 만들어지지 않은 문서입니다.</p>", {
      status: 404,
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  const url = new URL(req.url);
  const format = url.searchParams.get("format");
  const name = encodeURIComponent(reportDocs.fileBase(doc));
  if (format === "md") {
    return new NextResponse(reportDocs.toMarkdown(doc), {
      headers: { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename*=UTF-8''${name}.md` },
    });
  }
  if (url.searchParams.get("download") === "1") {
    return new NextResponse(reportDocs.toHTML(doc), {
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename*=UTF-8''${name}.html` },
    });
  }
  const html = reportDocs.toHTML(doc, { toolbar: { htmlUrl: `/api/doc/${kind}?download=1`, mdUrl: `/api/doc/${kind}?format=md` } });
  return new NextResponse(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
