const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");
const crypto = require("crypto");
const bank = require("./biology-questions");

for (const key of ["DATABASE_URL","ADMIN_PASSWORD","SESSION_SECRET"]) {
  if (!process.env[key]) { console.error("Missing environment variable:", key); process.exit(1); }
}
if (!Array.isArray(bank) || bank.length !== 68) {
  console.error("Biology question bank must contain exactly 68 questions."); process.exit(1);
}
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false },
  max: 5
});
const app = express();
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({limit:"100kb"}));
app.use(session({
  store: new PgSession({pool, tableName:"biology_sessions", createTableIfMissing:true}),
  name:"biology_exam_admin",
  secret:process.env.SESSION_SECRET,
  resave:false, saveUninitialized:false,
  cookie:{httpOnly:true, secure:"auto", sameSite:"lax", maxAge:8*60*60*1000}
}));
app.use("/api/admin/login", rateLimit({windowMs:15*60*1000,limit:8,standardHeaders:true,legacyHeaders:false}));
app.use(express.static(path.join(__dirname,"public")));
const models = { A: bank.slice(0,34), B: bank.slice(34,68) };
const publicQuestion = (q,i) => ({id:i+1,topic:q.topic,en:q.en,ar:q.ar,o:q.o,a:q.a});
const adminOnly = (req,res,next) => req.session?.isBiologyAdmin ? next() : res.status(401).json({error:"يلزم تسجيل دخول الإدارة."});
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);

async function init(){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS biology_attempts (
      id UUID PRIMARY KEY,
      full_name TEXT NOT NULL,
      model CHAR(1) NOT NULL CHECK (model IN ('A','B')),
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      submitted_at TIMESTAMPTZ,
      answers JSONB NOT NULL DEFAULT '{}'::jsonb,
      score INTEGER,
      total INTEGER NOT NULL DEFAULT 34,
      status TEXT NOT NULL DEFAULT 'started' CHECK (status IN ('started','completed'))
    );
    CREATE INDEX IF NOT EXISTS biology_attempts_started_idx ON biology_attempts(started_at DESC);
  `);
}
app.get("/healthz", asyncRoute(async(_req,res)=>{await pool.query("SELECT 1");res.json({ok:true,service:"biology-exam",questions:68});}));
app.get("/api/biology/models",(_req,res)=>res.json({A:34,B:34,total:68}));
app.post("/api/biology/start",asyncRoute(async(req,res)=>{
  const fullName=String(req.body.fullName||"").trim().slice(0,120);
  const model=String(req.body.model||"A").toUpperCase();
  if(!fullName) return res.status(400).json({error:"اكتب اسم الطالب."});
  if(!models[model]) return res.status(400).json({error:"اختر نموذج A أو B."});
  const id=crypto.randomUUID();
  await pool.query("INSERT INTO biology_attempts(id,full_name,model,total) VALUES($1,$2,$3,34)",[id,fullName,model]);
  const offset=model==="A"?0:34;
  res.json({attemptId:id,model,questions:models[model].map((q,i)=>publicQuestion(q,offset+i))});
}));
app.post("/api/biology/submit",asyncRoute(async(req,res)=>{
  const id=String(req.body.attemptId||"");
  const answers=req.body.answers;
  if(!/^[0-9a-f-]{36}$/i.test(id)||!answers||typeof answers!=="object"||Array.isArray(answers))
    return res.status(400).json({error:"بيانات التسليم غير صحيحة."});
  const found=await pool.query("SELECT * FROM biology_attempts WHERE id=$1",[id]);
  if(!found.rowCount) return res.status(404).json({error:"المحاولة غير موجودة."});
  const attempt=found.rows[0];
  if(attempt.status==="completed") return res.status(409).json({error:"تم تسليم هذه المحاولة مسبقًا."});
  const offset=attempt.model==="A"?0:34, selected=attempt.model==="A"?models.A:models.B;
  let score=0;
  const clean={};
  selected.forEach((q,i)=>{
    const raw=answers[String(i+1)];
    const choice=Number.isInteger(raw)&&raw>=0&&raw<q.o.length?raw:null;
    clean[String(i+1)]=choice;
    if(choice===q.c) score++;
  });
  await pool.query("UPDATE biology_attempts SET answers=$2::jsonb,score=$3,status='completed',submitted_at=NOW() WHERE id=$1",[id,JSON.stringify(clean),score]);
  const review=selected.map((q,i)=>({number:i+1,topic:q.topic,en:q.en,ar:q.ar,options:q.o,optionsAr:q.a,selected:clean[String(i+1)],correct:q.c,isCorrect:clean[String(i+1)]===q.c,unanswered:clean[String(i+1)]===null}));
  res.json({score,total:34,percent:Math.round(score/34*100),correct:score,wrong:34-score-Object.values(clean).filter(v=>v===null).length,unanswered:Object.values(clean).filter(v=>v===null).length,model:attempt.model,review});
}));
app.post("/api/admin/login",(req,res)=>{
  const pass=String(req.body.password||"");
  const a=Buffer.from(pass),b=Buffer.from(process.env.ADMIN_PASSWORD);
  const valid=a.length===b.length&&crypto.timingSafeEqual(a,b);
  if(!valid) return res.status(401).json({error:"كلمة المرور غير صحيحة."});
  req.session.isBiologyAdmin=true;res.json({ok:true});
});
app.post("/api/admin/logout",(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get("/api/admin/me",(req,res)=>res.json({authenticated:!!req.session?.isBiologyAdmin}));
app.get("/api/biology/admin/summary",adminOnly,asyncRoute(async(_req,res)=>{
  const r=await pool.query(`SELECT COUNT(*)::int attempts,COUNT(DISTINCT full_name)::int students,
    COUNT(*) FILTER(WHERE status='completed')::int completed,
    COALESCE(ROUND(AVG(score*100.0/NULLIF(total,0)) FILTER(WHERE status='completed')),0)::int avg
    FROM biology_attempts`);
  res.json(r.rows[0]);
}));
app.get("/api/biology/admin/attempts",adminOnly,asyncRoute(async(_req,res)=>{
  const r=await pool.query("SELECT id,full_name,model,started_at,submitted_at,score,total,status FROM biology_attempts ORDER BY started_at DESC LIMIT 1000");
  res.json(r.rows);
}));
app.get("/api/biology/admin/attempts/:id",adminOnly,asyncRoute(async(req,res)=>{
  const r=await pool.query("SELECT * FROM biology_attempts WHERE id=$1",[req.params.id]);
  if(!r.rowCount) return res.status(404).json({error:"المحاولة غير موجودة."});
  const a=r.rows[0],selected=a.model==="A"?models.A:models.B,offset=a.model==="A"?0:34;
  const review=selected.map((q,i)=>({number:i+1,topic:q.topic,en:q.en,ar:q.ar,options:q.o,optionsAr:q.a,selected:a.answers[String(i+1)]??null,correct:q.c,isCorrect:a.answers[String(i+1)]===q.c,unanswered:a.answers[String(i+1)]==null}));
  res.json({attempt:a,review,correct:review.filter(x=>x.isCorrect).length,wrong:review.filter(x=>!x.isCorrect&&!x.unanswered).length,unanswered:review.filter(x=>x.unanswered).length});
}));
app.get("/api/biology/admin/export.csv",adminOnly,asyncRoute(async(_req,res)=>{
  const r=await pool.query("SELECT full_name,model,score,total,status,started_at,submitted_at FROM biology_attempts ORDER BY started_at DESC");
  const cell=v=>'"'+String(v??"").replace(/"/g,'""')+'"';
  const rows=[["Student","Model","Score","Total","Status","Started At","Submitted At"],...r.rows.map(x=>[x.full_name,x.model,x.score,x.total,x.status,x.started_at,x.submitted_at])];
  res.setHeader("Content-Type","text/csv; charset=utf-8");res.setHeader("Content-Disposition",'attachment; filename="biology-results.csv"');
  res.send("\uFEFF"+rows.map(row=>row.map(cell).join(",")).join("\r\n"));
}));
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:"حدث خطأ في الخادم. حاول مرة أخرى."});});
const port=process.env.PORT||10000;
init().then(()=>app.listen(port,"0.0.0.0",()=>console.log("Biology exam listening on",port))).catch(e=>{console.error(e);process.exit(1);});
