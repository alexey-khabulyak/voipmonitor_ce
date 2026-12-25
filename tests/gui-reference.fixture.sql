-- Optional synthetic input for gui-reference.integration.ts.
-- Use ONLY in an empty disposable copy of GUI tables, instead of real CDR.
-- Replace the schema placeholder and bind @fixture_hash to SHA2(test password,256).
USE {{test_schema}};
SET SESSION sql_mode='';
INSERT INTO `groups`(id,name,is_admin,blocked,can_cdr,can_audit,can_pcap)
VALUES (1,'LabReaders',0,0,1,0,0);
INSERT INTO users(id,username,name,password,id_group,is_admin,blocked,can_cdr,can_audit,can_pcap)
VALUES (1,'reader25','Test reader',@fixture_hash,1,0,0,0,0,1),
       (2,'denied25','Test denied',@fixture_hash,NULL,0,0,0,0,0),
       (3,'admin25','Test admin',@fixture_hash,NULL,1,0,1,0,0);

-- Equal timestamps across page boundaries force a stable secondary ID sort.
INSERT INTO cdr(ID,calldate,callend,id_sensor,caller,called,duration,connect_duration,progress_time,
                sipcallerip,sipcalledip,sipcallerport,sipcalledport,lastSIPresponseNum,payload)
WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<100),
calls AS (SELECT n,utc_date()+interval (n DIV 4) second AS ts FROM seq)
SELECT n,ts,ts+interval 10 second,1+mod(n,2),concat('10',n),concat('20',n),
       10,if(mod(n,4)=0,NULL,8.125),0.125,inet_aton('192.0.2.1'),inet_aton('192.0.2.2'),
       5060,5060,if(mod(n,4)=0,486,200),if(mod(n,4)=0,NULL,8)
FROM calls;
