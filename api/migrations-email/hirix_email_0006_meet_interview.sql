-- hirix_email_0006_meet_interview.sql — the GOOGLE MEET INTERVIEW EMAIL every
-- company starts from (the product's own: mtId1 = mtId2 = '*'), 2026-12-23.
-- Sent to ONE candidate who chose a date and time (Choose interview slot), from
-- the "Send Google Meet invite" button on their round (screens/candidate,
-- candidateAction 'send_meet_invite'): the date and time they chose, the Meet
-- link the recruiter pasted, and a calendar invite (invite.ics) attached so it
-- goes into their calendar. Insert-if-absent, so a re-run never puts back
-- wording someone changed.

INSERT INTO "email_templates" (id, name, description, subject, variables, document, "isActive", "mtId1", "mtId2", "recordCreatedDate")
SELECT substr(md5(random()::text), 1, 24), 'Google Meet interview', 'Sent to one candidate from the "Send Google Meet invite" button: the date and time they chose and the Google Meet link, with a calendar invite attached.',
  'Your interview with {{companyName}} — {{date}}, {{time}}',
  '[{"name":"name","description":"The candidate''s name","required":true},{"name":"companyName","description":"Your company''s name","required":true},{"name":"interviewName","description":"The live interview","required":true},{"name":"date","description":"The day they chose","required":true},{"name":"time","description":"The time they chose","required":true},{"name":"meetLink","description":"The Google Meet link","required":true},{"name":"note","description":"Anything else to tell them (may be empty)","required":false}]'::jsonb,
  '{"kind":"xeplr-email","version":1,"id":"google_meet_interview","name":"Google Meet interview","subject":"Your interview with {{companyName}} — {{date}}, {{time}}","preheader":"Your Google Meet link and calendar invite.","blocks":[{"id":"b1","type":"text","props":{"text":"Dear {{name}},"}},{"id":"b2","type":"text","props":{"text":"Thank you for choosing a time. Your live interview for {{interviewName}} is confirmed."}},{"id":"b3","type":"text","props":{"text":"Date: {{date}}\nTime: {{time}}"}},{"id":"b4","type":"button","props":{"label":"Join Google Meet","href":"{{meetLink}}"}},{"id":"b5","type":"text","props":{"text":"{{note}}"}},{"id":"b6","type":"text","props":{"text":"A calendar invite is attached, so the interview can go straight into your calendar. Please join a few minutes early, with a working camera and microphone."}},{"id":"b7","type":"text","props":{"text":"Best regards,\n{{companyName}} Hiring Team"}}]}'::jsonb,
  true, '*', '*', now()
WHERE NOT EXISTS (SELECT 1 FROM "email_templates" WHERE name = 'Google Meet interview' AND "mtId1" = '*' AND "mtId2" = '*' AND "isActive");
