const express=require("express");
const crypto=require("crypto");
const rateLimit=require("express-rate-limit");
const bank=require("./biology-questions");
module.exports=function(pool){
 const router=express.Router();
 if(!Array.isArray(bank)||bank.length!==68)throw new Error("Biology bank must contain 68 questions");
 const models={A:bank.slice(0,34),B:bank.slice(34,68)};
 const publicQ=(q,i)=>({id:i+1,topic:q.topic,en:q.en,ar:q.ar,o:q.o,a:q.a});
 const admin=(req,res,next)=>req.session?.biologyStandaloneAdmin?next():res.status(401).json({error:"يلزم تسجيل دخول الإدارة."});
 const asyncRoute=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
 pool.query(`CREATE TABLE IF NOT EXISTS biology_standalone_attempts(
 id UUID PRIMARY KEY, full_name TEXT NOT NULL, model CHAR(1) NOT NULL CHECK(model IN ('A','B')),
 started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), submitted_at TIMESTAMPTZ,
 answers JSONB NOT NULL DEFAULT '{}'::jsonb, score INTEGER, total INTEGER NOT NULL DEFAULT 34,
 status TEXT NOT NULL DEFAULT 'started' CHECK(status IN ('started','completed'))
 ); CREATE INDEX IF NOT EXISTS biology_standalone_started_idx ON biology_standalone_attempts(started_at DESC);`)
 .catch(e=>console.error("Biology standalone schema:",e));
 router.get("/health",(_req,res)=>res.json({ok:true,questions:68}));
 router.get("/models",(_req,res)=>res.json({A:34,B:34,total:68}));
 router.post("/start",asyncRoute(async(req,res)=>{
  const fullName=String(req.body.fullName||"").trim().slice(0,120),model=String(req.body.model||"A").toUpperCase();
  if(!fullName)return res.status(400).json({error:"اكتب اسم الطالب."});
  if(!models[model])return res.status(400).json({error:"اختر نموذج A أو B."});
  const id=crypto.randomUUID();
  await pool.query("INSERT INTO biology_standalone_attempts(id,full_name,model,total) VALUES($1,$2,$3,34)",[id,fullName,model]);
  const base=model==="A"?0:34;
  res.json({attemptId:id,model,questions:models[model].map((q,i)=>publicQ(q,base+i))});
 }));
 router.post("/submit",asyncRoute(async(req,res)=>{
  const id=String(req.body.attemptId||""),answers=req.body.answers;
  if(!/^[0-9a-f-]{36}$/i.test(id)||!answers||typeof answers!=="object"||Array.isArray(answers))return res.status(400).json({error:"بيانات التسليم غير صحيحة."});
  const found=await pool.query("SELECT * FROM biology_standalone_attempts WHERE id=$1",[id]);
  if(!found.rowCount)return res.status(404).json({error:"المحاولة غير موجودة."});
  const attempt=found.rows[0];if(attempt.status==="completed")return res.status(409).json({error:"تم تسليم هذه المحاولة مسبقًا."});
  const selected=models[attempt.model],clean={};let score=0;
  selected.forEach((q,i)=>{const v=answers[String(i+1)];const choice=Number.isInteger(v)&&v>=0&&v<q.o.length?v:null;clean[String(i+1)]=choice;if(choice===q.c)score++;});
  await pool.query("UPDATE biology_standalone_attempts SET answers=$2::jsonb,score=$3,status='completed',submitted_at=NOW() WHERE id=$1",[id,JSON.stringify(clean),score]);
  const review=selected.map((q,i)=>({number:i+1,topic:q.topic,en:q.en,ar:q.ar,options:q.o,optionsAr:q.a,selected:clean[String(i+1)],correct:q.c,isCorrect:clean[String(i+1)]===q.c,unanswered:clean[String(i+1)]===null}));
  res.json({score,total:34,percent:Math.round(score/34*100),correct:score,wrong:review.filter(x=>!x.isCorrect&&!x.unanswered).length,unanswered:review.filter(x=>x.unanswered).length,model:attempt.model,review});
 }));
 router.post("/admin/login",rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:true,legacyHeaders:false}),(req,res)=>{
  const a=Buffer.from(String(req.body.password||"")),b=Buffer.from(process.env.ADMIN_PASSWORD||"");
  if(!a.length||a.length!==b.length||!crypto.timingSafeEqual(a,b))return res.status(401).json({error:"كلمة المرور غير صحيحة."});
  req.session.biologyStandaloneAdmin=true;res.json({ok:true});
 });
 router.post("/admin/logout",(req,res)=>{req.session.biologyStandaloneAdmin=false;res.json({ok:true});});
 router.get("/admin/summary",admin,asyncRoute(async(_req,res)=>{
  const r=await pool.query(`SELECT COUNT(*)::int attempts,COUNT(DISTINCT full_name)::int students,
  COUNT(*) FILTER(WHERE status='completed')::int completed,
  COALESCE(ROUND(AVG(score*100.0/NULLIF(total,0)) FILTER(WHERE status='completed')),0)::int avg
  FROM biology_standalone_attempts`);res.json(r.rows[0]);
 }));
 router.get("/admin/attempts",admin,asyncRoute(async(_req,res)=>{
  const r=await pool.query("SELECT id,full_name,model,started_at,submitted_at,score,total,status FROM biology_standalone_attempts ORDER BY started_at DESC LIMIT 1000");res.json(r.rows);
 }));
 router.get("/admin/attempts/:id",admin,asyncRoute(async(req,res)=>{
  const r=await pool.query("SELECT * FROM biology_standalone_attempts WHERE id=$1",[req.params.id]);
  if(!r.rowCount)return res.status(404).json({error:"المحاولة غير موجودة."});
  const a=r.rows[0],selected=models[a.model];
  const review=selected.map((q,i)=>({number:i+1,topic:q.topic,en:q.en,ar:q.ar,options:q.o,optionsAr:q.a,selected:a.answers[String(i+1)]??null,correct:q.c,isCorrect:a.answers[String(i+1)]===q.c,unanswered:a.answers[String(i+1)]==null}));
  res.json({attempt:a,review,correct:review.filter(x=>x.isCorrect).length,wrong:review.filter(x=>!x.isCorrect&&!x.unanswered).length,unanswered:review.filter(x=>x.unanswered).length});
 }));
 router.get("/admin/export.csv",admin,asyncRoute(async(_req,res)=>{
  const r=await pool.query("SELECT full_name,model,score,total,status,started_at,submitted_at FROM biology_standalone_attempts ORDER BY started_at DESC");
  const cell=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
  const rows=[["Student","Model","Score","Total","Status","Started At","Submitted At"],...r.rows.map(x=>[x.full_name,x.model,x.score,x.total,x.status,x.started_at,x.submitted_at])];
  res.setHeader("Content-Type","text/csv; charset=utf-8");res.setHeader("Content-Disposition",'attachment; filename="biology-exam-results.csv"');res.send("\uFEFF"+rows.map(x=>x.map(cell).join(",")).join("\r\n"));
 }));
 return router;
};