-- For a disposable, empty copy of the GUI tables only. Replace the schema
-- placeholder and set @fixture_hash to SHA2(test password,256) in this session.
USE {{test_schema}};
SET SESSION sql_mode='';
INSERT INTO users (id,username,name,password,id_group,is_admin,blocked,can_cdr,can_audit,can_activecalls,can_pcap,
  can_play_audio,can_download_audio,can_report_functions,no_rtp)
VALUES (98,'mgr','Test Admin',@fixture_hash,NULL,1,0,1,2,1,1,1,1,1,0),
       (10,'limited','First sensor',@fixture_hash,NULL,0,0,1,0,1,1,1,0,1,1),
       (11,'denied','No media',@fixture_hash,NULL,0,0,1,0,0,0,0,0,0,0);

-- Internal sensors.id is deliberately different from cdr.id_sensor.
-- The two loopback Manager fixtures share a key generated only for this test.
INSERT INTO `system` (type,content)
VALUES ('manager_key',JSON_OBJECT('key',TO_BASE64(RANDOM_BYTES(32)),'iv',TO_BASE64(RANDOM_BYTES(16))));
INSERT INTO sensors(id,id_sensor,name,host,port,disable,interface,default_for_active_call)
VALUES (1,41,'Alpha','127.0.0.1',60109,0,'test0',1),(2,42,'Beta','127.0.0.1',60110,0,'test1',0);
INSERT INTO users_sensors(user_id,sensor_id) VALUES(10,1);

INSERT INTO cdr(ID,calldate,callend,lastSIPresponseNum,duration,connect_duration,progress_time,caller,called,sipcallerip,sipcalledip,id_sensor)
VALUES (101,'2026-12-20 11:00:00','2026-12-20 11:00:30',200,30,26,2,'1001','1002',inet_aton('192.0.2.1'),inet_aton('192.0.2.2'),41),
       (102,'2026-12-20 11:00:00','2026-12-20 11:00:08',486,8,NULL,1,'1003','1004',inet_aton('192.0.2.3'),inet_aton('192.0.2.4'),42);
INSERT INTO cdr_next(cdr_ID,calldate,fbasename)
VALUES (101,'2026-12-20 11:00:00','lab'),(102,'2026-12-20 11:00:00','lab');
