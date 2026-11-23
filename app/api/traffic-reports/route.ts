import { getAllowedFileRoots, isExistingFilePathAllowed } from "@/lib/file-access";
import { listAllSessions } from "@/lib/session-reader";
import { resolveProject } from "@/lib/worktree";
import { readCompletedReports, saveCompletedReport, validateCompletedReport } from "@/lib/traffic-report-storage";

async function project(sessionId: string | null) {
  const session=(await listAllSessions()).find(s=>s.id===sessionId);
  if(!session)throw new Error("报告所属会话不存在");
  const root=(await resolveProject(session.cwd)).projectRoot;
  if(!isExistingFilePathAllowed(root,await getAllowedFileRoots()))throw new Error("无权访问报告所属项目");
  return root;
}
export async function GET(request: Request) {
  try {
    const sessionId=new URL(request.url).searchParams.get("sessionId");
    const root=await project(sessionId);
    return Response.json({reports:await readCompletedReports(root,sessionId!)});
  } catch(error) {return Response.json({error:String(error)},{status:400});}
}
export async function POST(request: Request) {
  try {
    const body=await request.text();
    if(body.length>2000000)return Response.json({error:"报告过大"},{status:413});
    const report=JSON.parse(body);validateCompletedReport(report);
    const root=await project(report.sessionId!);
    return Response.json({report:await saveCompletedReport(root,report)});
  } catch(error) {return Response.json({error:String(error)},{status:400});}
}
