# Medical Physics Exam Platform

Bilingual English/Arabic exam portal for the Medical Physics course.

## Features
- Student registration with full name and university number.
- English-first questions with optional Arabic translation.
- MCQ and True/False questions.
- Automatic grading and PostgreSQL persistence.
- Private admin dashboard at \`/admin\` with visit counts, student counts, completed/in-progress attempts, average score, and CSV export.
- Admin authentication uses an environment-provided password; no default password is included.

## Required Render environment variables
- \`DATABASE_URL\`: Render PostgreSQL **Internal Database URL**.
- \`ADMIN_PASSWORD\`: set a strong private password in Render Dashboard.
- \`SESSION_SECRET\`: long random secret (at least 32 random bytes).

## Deploy
- Runtime: Node
- Build command: \`npm install\`
- Start command: \`npm start\`
- Health check: \`/healthz\`

## Important data note
The question set currently contains a curated initial set of 25 bilingual questions from the supplied Model A PDF. The source PDFs do not include a separate official answer key; the initial grading keys are editorially assigned from the question wording and should be reviewed by the course instructor before a high-stakes exam. Expand the question bank after reconciling Model A and Model B to remove duplicates.

The Render Free PostgreSQL instance created for this project is temporary and expires on 2027-01-23. Export results before expiry or move to a persistent database plan.

## Privacy
The app stores student names, university numbers, attempts, submitted answers, grades, and basic visit counts. IP addresses are hashed before storage. Do not share the admin password or database URL.
