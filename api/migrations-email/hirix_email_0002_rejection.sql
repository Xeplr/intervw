-- hirix_email_0002_rejection.sql — the REJECTION EMAIL every company starts
-- from (the product's own: mtId1 = mtId2 = '*'). Sent to ONE candidate by the
-- "Send rejection email" button on a round whose result is Rejected
-- (screens/candidate, candidateAction 'send_rejection'). A company that
-- changes it in Email templates gets its own copy (@xeplr/email 1.3); this row
-- stays everyone else's. Designed (document): its HTML is made from the design
-- when the mail goes. Insert-if-absent, so a re-run adds nothing and never puts
-- back wording someone changed.

INSERT INTO "email_templates" (id, name, description, subject, variables, document, "isActive", "mtId1", "mtId2", "recordCreatedDate")
SELECT substr(md5(random()::text), 1, 24), 'Rejection', 'Sent to one candidate whose result is Rejected, from the "Send rejection email" button.',
  'Your application with {{companyName}}',
  '[{"name":"name","description":"The candidate''s name","required":true},{"name":"companyName","description":"Your company''s name","required":true},{"name":"interviewName","description":"The interview they gave","required":true}]'::jsonb,
  '{"kind":"xeplr-email","version":1,"id":"rejection","name":"Rejection","subject":"Your application with {{companyName}}","preheader":"An update on your application.","blocks":[{"id":"b1","type":"text","props":{"text":"Dear {{name}},"}},{"id":"b2","type":"text","props":{"text":"Thank you for taking the time to complete the interview for {{interviewName}}.\n\nAfter careful review, we have decided not to move forward with your application at this time."}},{"id":"b3","type":"text","props":{"text":"We appreciate your interest in {{companyName}} and wish you all the best in your search."}},{"id":"b4","type":"text","props":{"text":"Best regards,\n{{companyName}} Hiring Team"}}]}'::jsonb,
  true, '*', '*', now()
WHERE NOT EXISTS (SELECT 1 FROM "email_templates" WHERE name = 'Rejection' AND "mtId1" = '*' AND "mtId2" = '*' AND "isActive");
