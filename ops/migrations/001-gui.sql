-- Manual clean install only. Run through npm run db:install for preflight checks.
-- MySQL 8.0, GUI 2026.9.2.901 table metadata, no rows or site-specific counters.
-- References to the stock sensors table use its existing unsigned id_sensor key.
CREATE TABLE `telegram_chats` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(255) DEFAULT NULL,
  `token` varchar(255) DEFAULT NULL,
  `chat_id` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `billing_agregation_day_addresses` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `ip` int unsigned NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`ip`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_day_domains` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `domain` varchar(32) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`domain`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_day_numbers` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `number` varchar(20) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`number`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_exclude_addresses` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_agregation_exclude_domains` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `domain` varchar(32) DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_agregation_exclude_numbers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `number` varchar(32) DEFAULT NULL,
  `fixed` smallint DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_agregation_hour_addresses` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `ip` int unsigned NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`ip`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_hour_domains` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `domain` varchar(32) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`domain`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_hour_numbers` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `number` varchar(20) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`number`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_month_addresses` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `ip` int unsigned NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`ip`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_month_domains` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `domain` varchar(32) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`domain`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_month_numbers` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `number` varchar(20) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`number`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_partitions` (
  `type_partition` enum('hour','day','week','month') NOT NULL,
  `type_agregation` enum('addresses','numbers','domains') NOT NULL,
  `partition` int unsigned NOT NULL,
  PRIMARY KEY (`type_partition`,`type_agregation`,`partition`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED;

CREATE TABLE `billing_agregation_settings` (
  `enable_by_ip` tinyint DEFAULT NULL,
  `enable_by_number` tinyint DEFAULT NULL,
  `enable_by_domain` tinyint DEFAULT NULL,
  `week_start` tinyint DEFAULT NULL,
  `hours_history_in_days` int DEFAULT NULL,
  `days_history_in_weeks` int DEFAULT NULL,
  `weeks_history_in_months` int DEFAULT NULL,
  `months_history_in_years` int DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_agregation_week_addresses` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `ip` int unsigned NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`ip`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_week_domains` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `domain` varchar(32) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`domain`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_agregation_week_numbers` (
  `part` int unsigned NOT NULL,
  `time` int unsigned NOT NULL,
  `number` varchar(20) NOT NULL,
  `price_operator_mult100000` bigint unsigned DEFAULT NULL,
  `price_customer_mult100000` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`part`,`time`,`number`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1 ROW_FORMAT=COMPRESSED
PARTITION BY RANGE (`part`)
(PARTITION p0 VALUES LESS THAN (1) ENGINE = InnoDB);

CREATE TABLE `billing_exclude_addresses` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_exclude_domains` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `domain` varchar(32) DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_exclude_numbers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `side` enum('src','dst','both') DEFAULT NULL,
  `number` varchar(32) DEFAULT NULL,
  `fixed` smallint DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `currency` (
  `id` int NOT NULL AUTO_INCREMENT,
  `code` char(10) NOT NULL,
  `custom_code` char(10) DEFAULT NULL,
  `name` varchar(45) NOT NULL,
  `country_code` char(5) DEFAULT NULL,
  `main_currency` tinyint DEFAULT NULL,
  `exchange_rate` double DEFAULT NULL,
  `daily_update` tinyint DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `cb_anonymous_ips` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ip_anon_from` varbinary(16) NOT NULL,
  `ip_anon_to` varbinary(16) NOT NULL,
  `mask_anon_from` int NOT NULL,
  `mask_anon_to` int NOT NULL,
  `descr` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_anonymous_sipdomains` (
  `id` int NOT NULL AUTO_INCREMENT,
  `sipdomain_anon_from` text NOT NULL,
  `sipdomain_anon_to` text NOT NULL,
  `descr` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_country_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `country` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_domain_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `domain` text NOT NULL,
  `side` tinyint DEFAULT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_email_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `email` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_ip_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `ip` text NOT NULL,
  `trunk` tinyint DEFAULT '0',
  `server` tinyint DEFAULT '0',
  `sip_history_group` tinyint DEFAULT '0',
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_number_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `number` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_timeperiod` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` varchar(256) NOT NULL,
  `is_hourmin` tinyint DEFAULT NULL,
  `from_hour` tinyint DEFAULT NULL,
  `from_minute` tinyint DEFAULT NULL,
  `to_hour` tinyint DEFAULT NULL,
  `to_minute` tinyint DEFAULT NULL,
  `is_weekday` tinyint DEFAULT NULL,
  `from_weekday` tinyint DEFAULT NULL,
  `to_weekday` tinyint DEFAULT NULL,
  `is_monthday` tinyint DEFAULT NULL,
  `from_monthday` tinyint DEFAULT NULL,
  `to_monthday` tinyint DEFAULT NULL,
  `is_month` tinyint DEFAULT NULL,
  `from_month` tinyint DEFAULT NULL,
  `to_month` tinyint DEFAULT NULL,
  `note` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `descr` (`descr`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_ua_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `ua` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `api_sessions` (
  `username` varchar(256) DEFAULT NULL,
  `sessid` char(23) DEFAULT NULL,
  `date` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `custom_login_uid_convert` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `uid` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_uid` (`uid`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(32) DEFAULT NULL,
  `ip` text,
  `ip_with_proxy` text,
  `number` text,
  `domain` text,
  `vlan` text,
  `custom_headers_cdr` text,
  `custom_headers_message` text,
  `ip_number_domain_or` tinyint DEFAULT '0',
  `note` text,
  `blocked` tinyint DEFAULT NULL,
  `blocked_reason` varchar(1024) DEFAULT NULL,
  `max_bad_login_attempt` tinyint unsigned DEFAULT NULL,
  `password_expiration_days` smallint unsigned DEFAULT NULL,
  `enable_login_ip` text,
  `relogin_after_inactivity` smallint unsigned DEFAULT NULL,
  `logout_after_inactivity` smallint unsigned DEFAULT NULL,
  `can_cdr` tinyint DEFAULT '1',
  `can_play_audio` tinyint DEFAULT '1',
  `can_see_spectrogram` tinyint DEFAULT '0',
  `can_download_audio` tinyint DEFAULT '1',
  `can_transcribe_audio` tinyint DEFAULT '0',
  `can_listen_active_call` tinyint DEFAULT '1',
  `no_rtp` tinyint DEFAULT '0',
  `can_show_fax` tinyint DEFAULT '1',
  `can_pcap` tinyint DEFAULT '1',
  `can_upload_pcap` tinyint DEFAULT '1',
  `can_pcap_safespool` tinyint DEFAULT '0',
  `anon_pcap_download` tinyint DEFAULT '0',
  `can_messages` tinyint DEFAULT '1',
  `can_view_content_message` tinyint DEFAULT '1',
  `can_view_message_url` tinyint DEFAULT '1',
  `is_admin` tinyint DEFAULT '1',
  `can_write_cdr` tinyint DEFAULT '0',
  `simple_cdr` tinyint DEFAULT '0',
  `hide_cdr_groups` tinyint DEFAULT '0',
  `can_write_cdr_note` tinyint DEFAULT '0',
  `can_graphs` tinyint DEFAULT '0',
  `can_tracker` tinyint DEFAULT '0',
  `can_activecalls` tinyint DEFAULT '0',
  `can_activecalls_map` tinyint DEFAULT '0',
  `can_register` tinyint DEFAULT '0',
  `can_sip_msg` tinyint DEFAULT '0',
  `can_ss7` tinyint DEFAULT '0',
  `can_livesniffer` tinyint DEFAULT '0',
  `can_capture_rules` tinyint DEFAULT '0',
  `can_audit` tinyint DEFAULT '0',
  `can_alerts_edit` tinyint DEFAULT '0',
  `create_only_private_alerts` tinyint DEFAULT '0',
  `can_alerts_show_sent` tinyint DEFAULT '0',
  `can_reports_edit` tinyint DEFAULT '0',
  `create_only_private_reports` tinyint DEFAULT '0',
  `can_reports_show_sent` tinyint DEFAULT '0',
  `can_cdr_share_local_public` tinyint DEFAULT '0',
  `can_cdr_share_local_private` tinyint DEFAULT '0',
  `can_cdr_share_voipmonitor_org` tinyint DEFAULT '0',
  `hide_license_information` tinyint DEFAULT '0',
  `can_ipacc` tinyint DEFAULT '0',
  `can_mtr` tinyint DEFAULT '0',
  `can_backup_gui` tinyint DEFAULT '0',
  `can_edit_iplookup` tinyint DEFAULT '0',
  `can_show_sql_query` tinyint DEFAULT '0',
  `can_sensors_operations` tinyint DEFAULT '0',
  `show_only_connected_calls` tinyint DEFAULT '0',
  `can_dashboard` tinyint DEFAULT '0',
  `dashboard_read_only` tinyint DEFAULT '0',
  `can_report_functions` tinyint DEFAULT '0',
  `can_svg_paint` tinyint DEFAULT '0',
  `can_3d_rtp_charts` tinyint DEFAULT '0',
  `can_network` tinyint DEFAULT '0',
  `can_edit_codebooks` tinyint DEFAULT '0',
  `can_edit_all_templates` tinyint DEFAULT '0',
  `can_delete_all_templates` tinyint DEFAULT '0',
  `hide_change_password` tinyint DEFAULT '0',
  `hide_user_configuration` tinyint DEFAULT '0',
  `password_expired` tinyint DEFAULT '0',
  `crules_remove_expire_time` mediumint DEFAULT NULL,
  `crules_disable_expire_time` mediumint DEFAULT NULL,
  `default_lang` char(10) DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `users_settings` (
  `max_bad_login_attempt` tinyint unsigned DEFAULT NULL,
  `password_expiration_days` smallint unsigned DEFAULT NULL,
  `password_min_length` tinyint unsigned DEFAULT NULL,
  `password_min_small_letters` tinyint unsigned DEFAULT NULL,
  `password_min_large_letters` tinyint unsigned DEFAULT NULL,
  `password_min_numbers` tinyint unsigned DEFAULT NULL,
  `password_min_other_chars` tinyint unsigned DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `crontab` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` enum('create_csv_cdr','create_csv_message','create_csv_reg') DEFAULT NULL,
  `enable` tinyint DEFAULT NULL,
  `descr` varchar(256) DEFAULT NULL,
  `type_at` enum('every','at') DEFAULT NULL,
  `every_day_align` tinyint DEFAULT NULL,
  `at_hour` int DEFAULT NULL,
  `at_minute` int DEFAULT NULL,
  `at_day_of_week` char(20) DEFAULT NULL,
  `at_day_of_month` tinyint DEFAULT NULL,
  `time_interval` char(50) DEFAULT NULL,
  `start_shift_minutes` int DEFAULT NULL,
  `use_last_record_id` tinyint DEFAULT NULL,
  `send_to` varchar(1024) DEFAULT NULL,
  `send_from` varchar(256) DEFAULT NULL,
  `note` text,
  `last_run_at` datetime DEFAULT NULL,
  `config_filter_cdr` text,
  `config_filter_message` text,
  `config_filter_reg` text,
  `csv_store_prefix` varchar(256) DEFAULT NULL,
  `csv_send_in_attachment` tinyint DEFAULT NULL,
  `csv_delete_after_days` smallint unsigned DEFAULT NULL,
  `last_record_id` int unsigned DEFAULT NULL,
  `last_record_id_2` int unsigned DEFAULT NULL,
  `custom_columns_enable` tinyint DEFAULT NULL,
  `custom_columns_config` text,
  `custom_columns_group_by` varchar(256) DEFAULT NULL,
  `custom_columns_group_by_direction` enum('asc','desc') DEFAULT NULL,
  `custom_columns_order_by` varchar(256) DEFAULT NULL,
  `custom_columns_order_by_direction` enum('asc','desc') DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `report_problems_settings` (
  `mos_intervals` text,
  `percent_intervals` text
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `tracker_category` (
  `id` int NOT NULL AUTO_INCREMENT,
  `category` varchar(255) DEFAULT NULL,
  `color_text` char(10) DEFAULT NULL,
  `color_background` char(10) DEFAULT NULL,
  `description` text,
  `default_select` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `category` (`category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tracker_priority` (
  `id` int NOT NULL AUTO_INCREMENT,
  `priority` tinyint DEFAULT NULL,
  `color_text` char(10) DEFAULT NULL,
  `color_background` char(10) DEFAULT NULL,
  `description` text,
  `default_select` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `priority` (`priority`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tracker_status` (
  `id` int NOT NULL AUTO_INCREMENT,
  `status` varchar(255) DEFAULT NULL,
  `status_type` tinyint DEFAULT NULL,
  `color_text` char(10) DEFAULT NULL,
  `color_background` char(10) DEFAULT NULL,
  `description` text,
  `default_select` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `cdr_charts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(256) DEFAULT NULL,
  `order_int` smallint DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  `config_chart` text,
  `disable` tinyint DEFAULT NULL,
  `default` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `chart_cache` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `type` varchar(100) DEFAULT NULL,
  `from_time` datetime DEFAULT NULL,
  `name` varchar(100) DEFAULT NULL,
  `parameters` longtext,
  `at` datetime DEFAULT NULL,
  `valid_to` datetime DEFAULT NULL,
  `chart_data` longblob,
  PRIMARY KEY (`id`),
  KEY `name` (`name`),
  KEY `type_from_time` (`type`,`from_time`),
  KEY `parameters` (`parameters`(512)),
  KEY `at` (`at`),
  KEY `valid_to` (`valid_to`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `chart_sniffer_series` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `config_id` varchar(100) DEFAULT NULL,
  `config` mediumtext,
  `rotate_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `config_id` (`config_id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `chart_sniffer_series_cache` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `series_id` int unsigned NOT NULL,
  `from_time` datetime DEFAULT NULL,
  `type` enum('TA_MINUTES','TA_5MINUTES','TA_HOURS','TA_DAYS') DEFAULT NULL,
  `sensor_id` int DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  `updated_at` datetime DEFAULT NULL,
  `updated_counter` smallint unsigned DEFAULT NULL,
  `chart_data` mediumtext,
  PRIMARY KEY (`id`),
  UNIQUE KEY `comb_1` (`series_id`,`from_time`,`type`,`sensor_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `client_panel_data` (
  `id` varchar(1024) DEFAULT NULL,
  `session_id` varchar(1024) DEFAULT NULL,
  `data` text,
  `last_use` datetime DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `dashboard_chart_cache_settings` (
  `enable_for_all` tinyint unsigned DEFAULT NULL,
  `overlap_minutes` int unsigned DEFAULT NULL,
  `compute_processes` tinyint unsigned DEFAULT NULL,
  `temporarily_suspended` tinyint unsigned DEFAULT NULL,
  `temporarily_autosuspended` tinyint unsigned DEFAULT NULL,
  `temporarily_autosuspended_reason` varchar(1024) DEFAULT NULL,
  `temporarily_autosuspended_if_sqlf_cdr_gt` smallint unsigned DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cdr_custom_headers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` enum('fixed','dynamic') DEFAULT NULL,
  `state` enum('active','delete') DEFAULT NULL,
  `dynamic_table` smallint DEFAULT NULL,
  `dynamic_column` smallint DEFAULT NULL,
  `special_type` enum('max_length_sip_data','max_length_sip_packet','max_retransmission_invite','digest_username') DEFAULT NULL,
  `header_field` varchar(256) DEFAULT NULL,
  `do_not_add_colon` tinyint DEFAULT NULL,
  `name` varchar(256) DEFAULT NULL,
  `left_border` varchar(256) DEFAULT NULL,
  `right_border` varchar(256) DEFAULT NULL,
  `regular_expression` varchar(256) DEFAULT NULL,
  `default_for_legs_by_header` tinyint DEFAULT NULL,
  `show_as_column` tinyint DEFAULT NULL,
  `width_column` smallint DEFAULT NULL,
  `show_as_column_spy` tinyint DEFAULT NULL,
  `width_column_spy` smallint DEFAULT NULL,
  `correlated_http_field` varchar(256) DEFAULT NULL,
  `correlated_http_field_at_trim` tinyint(1) DEFAULT NULL,
  `screen_popup_field` tinyint(1) DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  `select_occurrence` tinyint DEFAULT NULL,
  `nth_occurrence` tinyint DEFAULT NULL,
  `direction` enum('request','response','both') DEFAULT NULL,
  `cseq_method` varchar(256) DEFAULT NULL,
  `sip_response_code` varchar(256) DEFAULT NULL,
  `use_at` datetime DEFAULT NULL,
  `delete_at` datetime DEFAULT NULL,
  `unique_check` varchar(256) DEFAULT NULL,
  `allow_missing_header` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_check` (`unique_check`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cdr_view_custom_url` (
  `id` int NOT NULL AUTO_INCREMENT,
  `descr` text NOT NULL,
  `url_name` varchar(20) NOT NULL,
  `url` text NOT NULL,
  `params` text,
  `cust_headers` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `url_name` (`url_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `message_custom_headers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` enum('fixed','dynamic') DEFAULT NULL,
  `state` enum('active','delete') DEFAULT NULL,
  `dynamic_table` smallint DEFAULT NULL,
  `dynamic_column` smallint DEFAULT NULL,
  `special_type` enum('gsm_dcs','gsm_voicemail','max_length_sip_data','max_length_sip_packet') DEFAULT NULL,
  `header_field` varchar(256) DEFAULT NULL,
  `do_not_add_colon` tinyint DEFAULT NULL,
  `name` varchar(256) DEFAULT NULL,
  `left_border` varchar(256) DEFAULT NULL,
  `right_border` varchar(256) DEFAULT NULL,
  `regular_expression` varchar(256) DEFAULT NULL,
  `default_for_legs_by_header` tinyint DEFAULT NULL,
  `show_as_column` tinyint DEFAULT NULL,
  `width_column` smallint DEFAULT NULL,
  `correlated_http_field` varchar(256) DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  `select_occurrence` tinyint DEFAULT NULL,
  `nth_occurrence` tinyint DEFAULT NULL,
  `direction` enum('request','response','both') DEFAULT NULL,
  `cseq_method` varchar(256) DEFAULT NULL,
  `sip_response_code` varchar(256) DEFAULT NULL,
  `use_at` datetime DEFAULT NULL,
  `delete_at` datetime DEFAULT NULL,
  `unique_check` varchar(256) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_check` (`unique_check`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `message_types` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(256) DEFAULT NULL,
  `descr` text,
  `like_content_type` text,
  `like_message` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `options_qualify` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(255) DEFAULT NULL,
  `type` set('options','subscribe','notify') DEFAULT NULL,
  `ip_src` text,
  `ip_dst` text,
  `number_src` text,
  `number_dst` text,
  `domain_src` text,
  `domain_dst` text,
  `ok_qualify_limit` int unsigned DEFAULT NULL,
  `ok_responses` text,
  `descr` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `options_qualify_settings` (
  `ok_qualify_limit` int unsigned DEFAULT NULL,
  `ok_responses` text
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `send_call_info` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(255) DEFAULT NULL,
  `info_on_set` set('183/180','200','INVITE','HANGUP') DEFAULT NULL,
  `info_on_match` enum('first','all') DEFAULT NULL,
  `request_url` varchar(255) DEFAULT NULL,
  `request_type` enum('get','post','json') DEFAULT NULL,
  `json_output` tinyint DEFAULT NULL,
  `auth_user` varchar(256) DEFAULT NULL,
  `auth_password` varchar(256) DEFAULT NULL,
  `headers` text,
  `fields` text,
  `suppress_parameters_encoding` tinyint DEFAULT NULL,
  `called_number_src` enum('default','to','uri') DEFAULT NULL,
  `called_domain_src` enum('default','to','uri') DEFAULT NULL,
  `additional_packet_information` tinyint DEFAULT NULL,
  `whitelist_number_caller` text,
  `blacklist_number_caller` text,
  `whitelist_number_called` text,
  `blacklist_number_called` text,
  `whitelist_ip_caller` text,
  `blacklist_ip_caller` text,
  `whitelist_ip_called` text,
  `blacklist_ip_called` text,
  `whitelist_domain_caller` text,
  `blacklist_domain_caller` text,
  `whitelist_domain_called` text,
  `blacklist_domain_called` text,
  `descr` text,
  `cust_headers` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `sip_msg_custom_headers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` enum('fixed','dynamic') DEFAULT NULL,
  `state` enum('active','delete') DEFAULT NULL,
  `dynamic_table` smallint DEFAULT NULL,
  `dynamic_column` smallint DEFAULT NULL,
  `header_field` varchar(256) DEFAULT NULL,
  `do_not_add_colon` tinyint DEFAULT NULL,
  `name` varchar(256) DEFAULT NULL,
  `left_border` varchar(256) DEFAULT NULL,
  `right_border` varchar(256) DEFAULT NULL,
  `regular_expression` varchar(256) DEFAULT NULL,
  `direction` enum('request','response','both') DEFAULT NULL,
  `show_as_column` tinyint DEFAULT NULL,
  `width_column` smallint DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  `use_at` datetime DEFAULT NULL,
  `delete_at` datetime DEFAULT NULL,
  `unique_check` varchar(256) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_check` (`unique_check`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daemon_control` (
  `id` int NOT NULL AUTO_INCREMENT,
  `action` varchar(255) NOT NULL,
  `param_1` text,
  `param_2` text,
  `param_3` text,
  `param_4` text,
  `timestamp` int NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `filter_domain_sensors` (
  `filter_domain_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  KEY `fk__filter_domain_sensors__filter_domain` (`filter_domain_id`),
  KEY `fk__filter_domain_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__filter_domain_sensors__filter_domain` FOREIGN KEY (`filter_domain_id`) REFERENCES `filter_domain` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__filter_domain_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `filter_ip_sensors` (
  `filter_ip_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  `sensor_id_2` int DEFAULT NULL,
  KEY `fk__filter_ip_sensors__filter_ip` (`filter_ip_id`),
  KEY `fk__filter_ip_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__filter_ip_sensors__filter_ip` FOREIGN KEY (`filter_ip_id`) REFERENCES `filter_ip` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__filter_ip_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `filter_sip_header_sensors` (
  `filter_sip_header_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  KEY `fk__filter_sip_header_sensors__filter_sip_header` (`filter_sip_header_id`),
  KEY `fk__filter_sip_header_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__filter_sip_header_sensors__filter_sip_header` FOREIGN KEY (`filter_sip_header_id`) REFERENCES `filter_sip_header` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__filter_sip_header_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `filter_telnum_sensors` (
  `filter_telnum_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  KEY `fk__filter_telnum_sensors__filter_telnum` (`filter_telnum_id`),
  KEY `fk__filter_telnum_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__filter_telnum_sensors__filter_telnum` FOREIGN KEY (`filter_telnum_id`) REFERENCES `filter_telnum` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__filter_telnum_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `hostname` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(64) DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `port` smallint unsigned NOT NULL DEFAULT '0',
  `color` varchar(16) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `ipport` (`ip`,`port`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `hostname_cache` (
  `ip` int unsigned NOT NULL,
  `name` varchar(256) DEFAULT NULL,
  `created_at` datetime NOT NULL,
  PRIMARY KEY (`ip`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `network_bridge` (
  `id` int NOT NULL AUTO_INCREMENT,
  `interface_name` varchar(45) NOT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `interface_name` (`interface_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `network_dns` (
  `hostname` varchar(64) NOT NULL DEFAULT 'default',
  `domain` varchar(255) DEFAULT NULL,
  `dns_1` varchar(15) DEFAULT NULL,
  `dns_2` varchar(15) DEFAULT NULL,
  `dns_3` varchar(15) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `network_ip_address` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `interface` varchar(64) NOT NULL,
  `mac_address` varchar(18) DEFAULT NULL,
  `vlan` tinyint(1) DEFAULT '0',
  `vlan_id` varchar(8) DEFAULT NULL,
  `type` tinyint(1) NOT NULL DEFAULT '0',
  `ip_address` varchar(15) DEFAULT NULL,
  `network_subnet` varchar(15) DEFAULT NULL,
  `dhcp_hostname` varchar(45) DEFAULT NULL,
  `dhcp_lease_time` int NOT NULL DEFAULT '3600',
  `dhcp_vendor` varchar(45) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `network_routing` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `network` varchar(45) DEFAULT NULL,
  `network_mask` varchar(15) DEFAULT NULL,
  `gateway` varchar(15) DEFAULT NULL,
  `source_ip` varchar(15) DEFAULT NULL,
  `interface` varchar(64) NOT NULL DEFAULT 'auto',
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `country_code` (
  `id` int NOT NULL AUTO_INCREMENT,
  `parent_id` int DEFAULT NULL,
  `code` char(5) DEFAULT NULL,
  `type` enum('continent','country') DEFAULT NULL,
  `name` varchar(255) DEFAULT NULL,
  `latitude` float DEFAULT NULL,
  `longitude` float DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_code` (`code`),
  KEY `fk__country_code__continent` (`parent_id`),
  CONSTRAINT `fk__country_code__continent` FOREIGN KEY (`parent_id`) REFERENCES `country_code` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `country_code_prefix` (
  `id` int NOT NULL AUTO_INCREMENT,
  `prefix` char(10) DEFAULT NULL,
  `country_code` char(5) DEFAULT NULL,
  `descr` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_prefix` (`prefix`),
  KEY `idx_country_code` (`country_code`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `customer_country_prefix` (
  `id` int NOT NULL AUTO_INCREMENT,
  `prefix` char(10) DEFAULT NULL,
  `country_code` char(5) DEFAULT NULL,
  `advanced_mode` tinyint DEFAULT NULL,
  `number_regexp_cond` varchar(256) DEFAULT NULL,
  `number_length_from` tinyint DEFAULT NULL,
  `number_length_to` tinyint DEFAULT NULL,
  `trim_prefixes` varchar(256) DEFAULT NULL,
  `trim_prefixes_only_one` tinyint DEFAULT NULL,
  `trim_prefix_length` tinyint DEFAULT NULL,
  `ips` text,
  `international_local` enum('international','local') DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_prefix` (`prefix`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `customer_country_prefix_sensors` (
  `sensor_id` int unsigned DEFAULT NULL,
  `id` int NOT NULL AUTO_INCREMENT,
  `prefix` char(10) DEFAULT NULL,
  `country_code` char(5) DEFAULT NULL,
  `advanced_mode` tinyint DEFAULT NULL,
  `number_regexp_cond` varchar(256) DEFAULT NULL,
  `number_length_from` tinyint DEFAULT NULL,
  `number_length_to` tinyint DEFAULT NULL,
  `trim_prefixes` varchar(256) DEFAULT NULL,
  `trim_prefixes_only_one` tinyint DEFAULT NULL,
  `trim_prefix_length` tinyint DEFAULT NULL,
  `ips` text,
  `international_local` enum('international','local') DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__customer_country_prefix_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__customer_country_prefix_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `customer_prefix` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_customer` int DEFAULT NULL,
  `name` varchar(64) DEFAULT NULL,
  `prefix` varchar(32) DEFAULT NULL,
  `domain` varchar(64) DEFAULT NULL,
  `domainbeforeprefix` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `id_customer` (`id_customer`),
  KEY `prefix` (`prefix`),
  KEY `domain` (`domain`),
  KEY `domainbeforeprefix` (`domainbeforeprefix`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `geoip_customer_type` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `latitude` float DEFAULT NULL,
  `longitude` float DEFAULT NULL,
  `country_code` char(5) DEFAULT NULL,
  `descr` varchar(64) DEFAULT NULL,
  `note` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `holiday_state` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `country_code` char(5) DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `international_rules` (
  `international_prefixes` varchar(256) DEFAULT NULL,
  `international_number_min_length` tinyint DEFAULT NULL,
  `international_number_min_length_prefixes_strict` tinyint DEFAULT NULL,
  `country_code_for_local_numbers` char(5) DEFAULT NULL,
  `enable_check_napa_without_prefix` tinyint DEFAULT NULL,
  `min_length_napa_without_prefix` tinyint DEFAULT NULL,
  `skip_prefixes` varchar(256) DEFAULT NULL,
  `skip_prefixes_only_one` tinyint DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `abort_requests` (
  `request_id` varchar(512) NOT NULL,
  `time` datetime DEFAULT NULL,
  PRIMARY KEY (`request_id`),
  KEY `time` (`time`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `active_requests` (
  `timestamp_id` varchar(255) NOT NULL,
  `time` int unsigned DEFAULT NULL,
  PRIMARY KEY (`timestamp_id`),
  KEY `time` (`time`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `custom_cleaning` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` enum('cleaning_cdr','cleaning_message') DEFAULT NULL,
  `enable` tinyint DEFAULT NULL,
  `descr` varchar(256) DEFAULT NULL,
  `at_hour` int DEFAULT NULL,
  `at_minute` int DEFAULT NULL,
  `send_report_to` varchar(1024) DEFAULT NULL,
  `send_report_from` varchar(256) DEFAULT NULL,
  `note` text,
  `last_run_at` datetime DEFAULT NULL,
  `cleaning_db_records_enable` tinyint DEFAULT NULL,
  `cleaning_db_records_older_than_days` smallint unsigned DEFAULT NULL,
  `cleaning_sip_pcaps_enable` tinyint DEFAULT NULL,
  `cleaning_sip_pcaps_older_than_days` smallint unsigned DEFAULT NULL,
  `cleaning_rtp_pcaps_enable` tinyint DEFAULT NULL,
  `cleaning_rtp_pcaps_older_than_days` smallint unsigned DEFAULT NULL,
  `config_filter_cdr` text,
  `config_filter_message` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `custom_cleaning_settings` (
  `enable_delete_records` tinyint unsigned DEFAULT NULL,
  `enable_delete_pcaps` tinyint unsigned DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `file_cache` (
  `id` int NOT NULL AUTO_INCREMENT,
  `type` varchar(100) DEFAULT NULL,
  `parameters` text,
  `at` datetime DEFAULT NULL,
  `content` longblob,
  PRIMARY KEY (`id`),
  KEY `type_parameters` (`type`,`parameters`(512)),
  KEY `at` (`at`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `intervals_colors` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `description` varchar(255) DEFAULT NULL,
  `intervals_colors` text,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `locale_lang` (
  `id` int NOT NULL AUTO_INCREMENT,
  `lang_short` char(10) DEFAULT NULL,
  `lang` char(100) DEFAULT NULL,
  `note` text,
  `flag_name` varchar(256) DEFAULT NULL,
  `flag_size` int DEFAULT NULL,
  `flag_type` varchar(256) DEFAULT NULL,
  `flag_content` mediumblob,
  PRIMARY KEY (`id`),
  UNIQUE KEY `lang_short` (`lang_short`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tree_arrange` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `parent_id` int unsigned DEFAULT NULL,
  `data_type` varchar(255) DEFAULT NULL,
  `folder` tinyint DEFAULT NULL,
  `name` varchar(255) DEFAULT NULL,
  `data_id` int unsigned DEFAULT NULL,
  `order` int unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__tree_arrange__tree_arrange` (`parent_id`),
  CONSTRAINT `fk__tree_arrange__tree_arrange` FOREIGN KEY (`parent_id`) REFERENCES `tree_arrange` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `whisper_models` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `type` enum('whisper.cpp','openai') DEFAULT NULL,
  `model` varchar(64) DEFAULT NULL,
  `version` smallint unsigned DEFAULT NULL,
  `download_at` datetime DEFAULT NULL,
  `version_available` smallint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `id_holiday_state` int DEFAULT NULL,
  `peak_offpeak` tinyint DEFAULT NULL,
  `default_peak_starts_hour` tinyint unsigned DEFAULT NULL,
  `default_peak_starts_minute` tinyint unsigned DEFAULT NULL,
  `default_peak_ends_hour` tinyint unsigned DEFAULT NULL,
  `default_peak_ends_minute` tinyint unsigned DEFAULT NULL,
  `default_weekend_start` tinyint unsigned DEFAULT NULL,
  `default_price` decimal(16,8) DEFAULT NULL,
  `default_price_peak` decimal(16,8) DEFAULT NULL,
  `default_t1` int DEFAULT NULL,
  `default_t2` int DEFAULT NULL,
  `default_use_for_number_format` enum('original','normalized','both') DEFAULT NULL,
  `default_use_for_number_type` enum('local','international','both') DEFAULT NULL,
  `default_customer_billing` tinyint DEFAULT NULL,
  `currency_code` char(10) DEFAULT NULL,
  `timezone_name` varchar(64) DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`),
  KEY `fk__billing__holiday_state` (`id_holiday_state`),
  CONSTRAINT `fk__billing__holiday_state` FOREIGN KEY (`id_holiday_state`) REFERENCES `holiday_state` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_custhead_cdr_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `cdr_custom_headers_id` int NOT NULL,
  `content` text NOT NULL,
  `descr` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`),
  KEY `fk__cb_custhead_cdr_groups__cdr_custom_headers` (`cdr_custom_headers_id`),
  CONSTRAINT `fk__cb_custhead_cdr_groups__cdr_custom_headers` FOREIGN KEY (`cdr_custom_headers_id`) REFERENCES `cdr_custom_headers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `cb_custhead_msg_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `msg_custom_headers_id` int NOT NULL,
  `content` text NOT NULL,
  `descr` text NOT NULL,
  `note` text,
  PRIMARY KEY (`id`),
  KEY `fk__cb_custhead_msg_groups__message_custom_headers` (`msg_custom_headers_id`),
  CONSTRAINT `fk__cb_custhead_msg_groups__message_custom_headers` FOREIGN KEY (`msg_custom_headers_id`) REFERENCES `message_custom_headers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `groups_sensors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `group_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__groups_sensors__groups` (`group_id`),
  KEY `fk__groups_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__groups_sensors__groups` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__groups_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `users` (
  `id` int NOT NULL AUTO_INCREMENT,
  `username` varchar(256) DEFAULT NULL,
  `name` varchar(256) DEFAULT NULL,
  `password` varchar(64) DEFAULT NULL,
  `secret` varchar(64) DEFAULT NULL,
  `req_2fa` tinyint DEFAULT '0',
  `is_gsign_default` tinyint DEFAULT NULL,
  `is_ms_sign_default` tinyint DEFAULT NULL,
  `is_shib_default` tinyint DEFAULT NULL,
  `ip` text,
  `ip_with_proxy` text,
  `number` mediumtext,
  `domain` text,
  `vlan` text,
  `custom_headers_cdr` text,
  `custom_headers_message` text,
  `ip_number_domain_or` tinyint DEFAULT '0',
  `id_group` int DEFAULT NULL,
  `note` text,
  `blocked` tinyint DEFAULT NULL,
  `blocked_reason` varchar(1024) DEFAULT NULL,
  `max_bad_login_attempt` tinyint unsigned DEFAULT NULL,
  `password_expiration_days` smallint unsigned DEFAULT NULL,
  `enable_login_ip` text,
  `relogin_after_inactivity` smallint unsigned DEFAULT NULL,
  `logout_after_inactivity` smallint unsigned DEFAULT NULL,
  `gsign_emails` text,
  `ms_sign_emails` text,
  `can_cdr` tinyint DEFAULT '1',
  `can_play_audio` tinyint DEFAULT '1',
  `can_see_spectrogram` tinyint DEFAULT '0',
  `can_download_audio` tinyint DEFAULT '1',
  `can_transcribe_audio` tinyint DEFAULT '0',
  `can_listen_active_call` tinyint DEFAULT '1',
  `no_rtp` tinyint DEFAULT '0',
  `can_show_fax` tinyint DEFAULT '1',
  `can_pcap` tinyint DEFAULT '1',
  `can_upload_pcap` tinyint DEFAULT '1',
  `can_pcap_safespool` tinyint DEFAULT '0',
  `anon_pcap_download` tinyint DEFAULT '0',
  `can_messages` tinyint DEFAULT '1',
  `can_view_content_message` tinyint DEFAULT '1',
  `can_view_message_url` tinyint DEFAULT '1',
  `is_admin` tinyint DEFAULT '1',
  `can_write_cdr` tinyint DEFAULT '0',
  `simple_cdr` tinyint DEFAULT '0',
  `hide_cdr_groups` tinyint DEFAULT '0',
  `can_write_cdr_note` tinyint DEFAULT '0',
  `can_graphs` tinyint DEFAULT '0',
  `can_tracker` tinyint DEFAULT '0',
  `can_activecalls` tinyint DEFAULT '0',
  `can_activecalls_map` tinyint DEFAULT '0',
  `can_register` tinyint DEFAULT '0',
  `can_sip_msg` tinyint DEFAULT '0',
  `can_ss7` tinyint DEFAULT '0',
  `can_livesniffer` tinyint DEFAULT '0',
  `can_capture_rules` tinyint DEFAULT '0',
  `can_audit` tinyint DEFAULT '0',
  `can_alerts_edit` tinyint DEFAULT '0',
  `create_only_private_alerts` tinyint DEFAULT '0',
  `can_alerts_show_sent` tinyint DEFAULT '0',
  `can_reports_edit` tinyint DEFAULT '0',
  `create_only_private_reports` tinyint DEFAULT '0',
  `can_reports_show_sent` tinyint DEFAULT '0',
  `can_cdr_share_local_public` tinyint DEFAULT '0',
  `can_cdr_share_local_private` tinyint DEFAULT '0',
  `can_cdr_share_voipmonitor_org` tinyint DEFAULT '0',
  `hide_license_information` tinyint DEFAULT '0',
  `can_ipacc` tinyint DEFAULT '0',
  `can_mtr` tinyint DEFAULT '0',
  `can_backup_gui` tinyint DEFAULT '0',
  `can_edit_iplookup` tinyint DEFAULT '0',
  `can_show_sql_query` tinyint DEFAULT '0',
  `can_sensors_operations` tinyint DEFAULT '0',
  `show_only_connected_calls` tinyint DEFAULT '0',
  `can_dashboard` tinyint DEFAULT '0',
  `dashboard_read_only` tinyint DEFAULT '0',
  `can_report_functions` tinyint DEFAULT '0',
  `can_svg_paint` tinyint DEFAULT '0',
  `can_3d_rtp_charts` tinyint DEFAULT '0',
  `can_network` tinyint DEFAULT '0',
  `can_edit_codebooks` tinyint DEFAULT '0',
  `can_edit_all_templates` tinyint DEFAULT '0',
  `can_delete_all_templates` tinyint DEFAULT '0',
  `hide_change_password` tinyint DEFAULT '0',
  `hide_user_configuration` tinyint DEFAULT '0',
  `password_expired` tinyint DEFAULT '0',
  `crules_remove_expire_time` mediumint DEFAULT NULL,
  `crules_disable_expire_time` mediumint DEFAULT NULL,
  `default_lang` char(10) DEFAULT NULL,
  `email` varchar(256) DEFAULT NULL,
  `uc_color_theme_shift_h` smallint DEFAULT NULL,
  `uc_color_theme_shift_s` smallint DEFAULT NULL,
  `uc_color_theme_shift_v` smallint DEFAULT NULL,
  `uc_color_theme_shift` char(7) DEFAULT NULL,
  `uc_color_grid_header_background` char(7) DEFAULT NULL,
  `uc_color_grid_header_text` char(7) DEFAULT NULL,
  `uc_color_grid_header_text_sorted` char(7) DEFAULT NULL,
  `uc_color_grid_expander_background` char(7) DEFAULT NULL,
  `uc_color_toolbar_background` char(7) DEFAULT NULL,
  `uc_color_tab_active_background` char(7) DEFAULT NULL,
  `uc_color_tab_active_text` char(7) DEFAULT NULL,
  `uc_color_tab_inactive_background` char(7) DEFAULT NULL,
  `uc_color_tab_inactive_text` char(7) DEFAULT NULL,
  `uc_extjs_theme` varchar(32) DEFAULT NULL,
  `uc_font_main_menu` varchar(256) DEFAULT NULL,
  `uc_disable_confirm_before_unload` tinyint DEFAULT NULL,
  `uc_enable_dns_cdr` tinyint DEFAULT '0',
  `uc_enable_dns_message` tinyint DEFAULT '0',
  `uc_enable_dns_ss7` tinyint DEFAULT '0',
  `uc_enable_flags_cdr_number` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_cdr_ip` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_message_number` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_message_ip` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_ss7_number` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_ss7_ip` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_register_number` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_flags_register_ip` enum('left','right','disable') DEFAULT 'left',
  `uc_enable_highlight_diff_ptime_rtp_sdp` tinyint DEFAULT '1',
  `uc_limit_highlight_diff_ptime_rtp_sdp` tinyint DEFAULT '0',
  `uc_csv_field_separator` enum('comma','semicolon') DEFAULT NULL,
  `last_active_gui_version` varchar(100) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `is_gsign_default` (`is_gsign_default`),
  UNIQUE KEY `is_ms_sign_default` (`is_ms_sign_default`),
  UNIQUE KEY `is_shib_default` (`is_shib_default`),
  KEY `username` (`username`),
  KEY `password` (`password`),
  KEY `users_ibfk_1` (`id_group`),
  CONSTRAINT `users_ibfk_1` FOREIGN KEY (`id_group`) REFERENCES `groups` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `message_no_hash_rules` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(256) DEFAULT NULL,
  `msg_custom_headers_id` int NOT NULL,
  `header_regexp` text,
  `content_regexp` text,
  `descr` text,
  PRIMARY KEY (`id`),
  KEY `fk__message_no_hash_rules__message_custom_headers` (`msg_custom_headers_id`),
  CONSTRAINT `fk__message_no_hash_rules__message_custom_headers` FOREIGN KEY (`msg_custom_headers_id`) REFERENCES `message_custom_headers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `options_qualify_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `options_qualify_id` int NOT NULL,
  `type` enum('ip_src','ip_dst','number_src','number_dst','domain_src','domain_dst') DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  `number_group_id` int DEFAULT NULL,
  `domain_group_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__options_qualify_groups__options_qualify` (`options_qualify_id`),
  KEY `fk__options_qualify_groups__cb_ip_groups` (`ip_group_id`),
  KEY `fk__options_qualify_groups__cb_number_groups` (`number_group_id`),
  KEY `fk__options_qualify_groups__cb_domain_groups` (`domain_group_id`),
  CONSTRAINT `fk__options_qualify_groups__cb_domain_groups` FOREIGN KEY (`domain_group_id`) REFERENCES `cb_domain_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__options_qualify_groups__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__options_qualify_groups__cb_number_groups` FOREIGN KEY (`number_group_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__options_qualify_groups__options_qualify` FOREIGN KEY (`options_qualify_id`) REFERENCES `options_qualify` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `send_call_info_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `send_call_info_id` int NOT NULL,
  `type` enum('number_caller_whitelist','number_caller_blacklist','number_called_whitelist','number_called_blacklist','ip_caller_whitelist','ip_caller_blacklist','ip_called_whitelist','ip_called_blacklist','domain_caller_whitelist','domain_caller_blacklist','domain_called_whitelist','domain_called_blacklist') DEFAULT NULL,
  `number_group_id` int DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  `domain_group_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__send_call_info_groups__send_call_info_2` (`send_call_info_id`),
  KEY `fk__send_call_info__cb_number_groups` (`number_group_id`),
  KEY `fk__send_call_info__cb_ip_groups` (`ip_group_id`),
  KEY `fk__send_call_info__cb_domain_groups` (`domain_group_id`),
  CONSTRAINT `fk__send_call_info__cb_domain_groups` FOREIGN KEY (`domain_group_id`) REFERENCES `cb_domain_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__send_call_info__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__send_call_info__cb_number_groups` FOREIGN KEY (`number_group_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__send_call_info_groups__send_call_info_2` FOREIGN KEY (`send_call_info_id`) REFERENCES `send_call_info` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `hostname_sensors` (
  `hostname_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  KEY `fk__hostname_sensors__hostname` (`hostname_id`),
  KEY `fk__hostname_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__hostname_sensors__hostname` FOREIGN KEY (`hostname_id`) REFERENCES `hostname` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__hostname_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `network_bridge_interfaces` (
  `id` int NOT NULL AUTO_INCREMENT,
  `interface` varchar(45) NOT NULL,
  `id_network_bridge` int NOT NULL,
  PRIMARY KEY (`id`),
  KEY `fk_id_network_bridge` (`id_network_bridge`),
  CONSTRAINT `fk_id_network_bridge` FOREIGN KEY (`id_network_bridge`) REFERENCES `network_bridge` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `customer_country_prefix_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `customer_country_prefix_id` int NOT NULL,
  `type` enum('ip_src','ip_dst') DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__customer_country_prefix_groups__customer_country_prefix` (`customer_country_prefix_id`),
  KEY `fk__customer_country_prefix_groups__cb_ip_groups` (`ip_group_id`),
  CONSTRAINT `fk__customer_country_prefix_groups__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__customer_country_prefix_groups__customer_country_prefix` FOREIGN KEY (`customer_country_prefix_id`) REFERENCES `customer_country_prefix` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `customer_country_prefix_sensors_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `customer_country_prefix_sensors_id` int NOT NULL,
  `type` enum('ip_src','ip_dst') DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__customer_country_prefix_s_groups__customer_country_prefix_s` (`customer_country_prefix_sensors_id`),
  KEY `fk__customer_country_prefix_s_groups__cb_ip_groups` (`ip_group_id`),
  CONSTRAINT `fk__customer_country_prefix_s_groups__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__customer_country_prefix_s_groups__customer_country_prefix_s` FOREIGN KEY (`customer_country_prefix_sensors_id`) REFERENCES `customer_country_prefix_sensors` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `geoip_customer` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `type_id` int unsigned DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `ip_from` int unsigned DEFAULT NULL,
  `ip_to` int unsigned DEFAULT NULL,
  `latitude` float DEFAULT NULL,
  `longitude` float DEFAULT NULL,
  `country_code` char(5) DEFAULT NULL,
  `descr` varchar(64) DEFAULT NULL,
  `note` text,
  PRIMARY KEY (`id`),
  KEY `fk__geoip_customer__geoip_customer_type` (`type_id`),
  CONSTRAINT `fk__geoip_customer__geoip_customer_type` FOREIGN KEY (`type_id`) REFERENCES `geoip_customer_type` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `holiday_state_date` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_holiday_state` int DEFAULT NULL,
  `type_holiday` enum('fixed','movable','easter_monday','easter_friday') DEFAULT NULL,
  `date` date DEFAULT NULL,
  `month` tinyint DEFAULT NULL,
  `month_day` tinyint DEFAULT NULL,
  `name` varchar(45) NOT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`),
  KEY `fk__holiday_state__date` (`id_holiday_state`),
  CONSTRAINT `fk__holiday_state__date` FOREIGN KEY (`id_holiday_state`) REFERENCES `holiday_state` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `locale_string` (
  `id` int NOT NULL AUTO_INCREMENT,
  `locale_id` int NOT NULL,
  `type` char(20) DEFAULT NULL,
  `string_order` int DEFAULT NULL,
  `string_id` varchar(200) DEFAULT NULL,
  `string_en` text,
  `string_locale` text,
  PRIMARY KEY (`id`),
  UNIQUE KEY `locale_id` (`locale_id`,`type`,`string_id`),
  CONSTRAINT `locale` FOREIGN KEY (`locale_id`) REFERENCES `locale_lang` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `alerts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alert_type` tinyint NOT NULL,
  `data_table` enum('cdr','message') DEFAULT NULL,
  `descr` text NOT NULL,
  `every_min` int DEFAULT NULL,
  `delay_execution_by_min` int DEFAULT NULL,
  `maximum_oldest_cdr_hour` int DEFAULT NULL,
  `maximum_oldest_cdr_min` int DEFAULT NULL,
  `select_sensors` varchar(1024) DEFAULT NULL,
  `agregation_sensors` tinyint(1) DEFAULT NULL,
  `mos_lt` float DEFAULT NULL,
  `mos_side` tinyint DEFAULT NULL,
  `mos_xr_avg_lt` float DEFAULT NULL,
  `mos_xr_avg_side` tinyint DEFAULT NULL,
  `mos_xr_min_lt` float DEFAULT NULL,
  `mos_xr_min_side` tinyint DEFAULT NULL,
  `mos_silence_avg_lt` float DEFAULT NULL,
  `mos_silence_avg_side` tinyint DEFAULT NULL,
  `mos_silence_min_lt` float DEFAULT NULL,
  `mos_silence_min_side` tinyint DEFAULT NULL,
  `mos_lqo_caller_lt` float DEFAULT NULL,
  `mos_lqo_called_lt` float DEFAULT NULL,
  `packets_lost_perc_gt` decimal(5,2) DEFAULT NULL,
  `packets_lost_side` tinyint DEFAULT NULL,
  `jitter_gt` double DEFAULT NULL,
  `jitter_side` tinyint DEFAULT NULL,
  `delay_limit_ge` int DEFAULT NULL,
  `delay_count_gt` int DEFAULT NULL,
  `delay_side` tinyint DEFAULT NULL,
  `silence_gt` int DEFAULT NULL,
  `silence_end_gt` int DEFAULT NULL,
  `silence_side` tinyint DEFAULT NULL,
  `clipping_gt` int DEFAULT NULL,
  `clipping_side` int DEFAULT NULL,
  `cb_rtp_ip_groups_id` int DEFAULT NULL,
  `rtp_ip` text,
  `duration_gt` int DEFAULT NULL,
  `pdd_gt` int DEFAULT NULL,
  `pdd_lt` int DEFAULT NULL,
  `diff_gt` float DEFAULT NULL,
  `one_way` tinyint DEFAULT NULL,
  `without_stream` tinyint DEFAULT NULL,
  `last_sip_response_num` varchar(256) DEFAULT NULL,
  `reason_type` tinyint DEFAULT NULL,
  `reason_filter` varchar(256) DEFAULT NULL,
  `interrupted_call` tinyint DEFAULT NULL,
  `interrupted_call_time_tolerance` smallint DEFAULT NULL,
  `occurences_gt` int DEFAULT NULL,
  `occurences_perc_gt` decimal(5,2) DEFAULT NULL,
  `occurences_perc_from_all` tinyint DEFAULT NULL,
  `occurences_gt_perc_cond` enum('or','and') DEFAULT NULL,
  `occurences_by` enum('total','main','group_by') DEFAULT NULL,
  `cdr_gt` int DEFAULT NULL,
  `cps_gt` int DEFAULT NULL,
  `dscp_caller_sip_ge` int unsigned DEFAULT NULL,
  `dscp_caller_sip_lt` int unsigned DEFAULT NULL,
  `dscp_caller_sip_eq` int unsigned DEFAULT NULL,
  `dscp_called_sip_ge` int unsigned DEFAULT NULL,
  `dscp_called_sip_lt` int unsigned DEFAULT NULL,
  `dscp_called_sip_eq` int unsigned DEFAULT NULL,
  `dscp_caller_rtp_ge` int unsigned DEFAULT NULL,
  `dscp_caller_rtp_lt` int unsigned DEFAULT NULL,
  `dscp_caller_rtp_eq` int unsigned DEFAULT NULL,
  `dscp_called_rtp_ge` int unsigned DEFAULT NULL,
  `dscp_called_rtp_lt` int unsigned DEFAULT NULL,
  `dscp_called_rtp_eq` int unsigned DEFAULT NULL,
  `dscp_cond_or` tinyint DEFAULT NULL,
  `asr_lt` int DEFAULT NULL,
  `ner_lt` int DEFAULT NULL,
  `seer_lt` int DEFAULT NULL,
  `acd_lt` int DEFAULT NULL,
  `group_by` enum('none','sip_src','sip_src_group','sip_dst','sip_dst_group','number_src','number_src_group','country_sip_src','country_sip_dst') DEFAULT NULL,
  `group_by_secondary` enum('none','sip_src') DEFAULT NULL,
  `group_by_number_length` tinyint DEFAULT NULL,
  `group_by_ignore_first_n_occurences` tinyint DEFAULT NULL,
  `group_order` enum('alpha','count_desc','count_hier_desc') DEFAULT NULL,
  `max_or_avg` enum('max','avg') DEFAULT NULL,
  `avg_or_perc` enum('avg','perc95','perc99') DEFAULT NULL,
  `time_basis` enum('calldate','callend') DEFAULT NULL,
  `ipe_cdr_custom_headers_id` int DEFAULT NULL,
  `ipe_error` char(3) DEFAULT NULL,
  `call_timedout_bye` tinyint DEFAULT NULL,
  `call_timedout_absolute` tinyint DEFAULT NULL,
  `call_timedout_rtp` tinyint DEFAULT NULL,
  `call_timedout_oneway` tinyint DEFAULT NULL,
  `time_without_call_minutes` int unsigned DEFAULT NULL,
  `time_without_call_only_connected` tinyint DEFAULT NULL,
  `concurrent_calls_limit_gt` int unsigned DEFAULT NULL,
  `concurrent_calls_limit_lt` int unsigned DEFAULT NULL,
  `concurrent_calls_minutes` int unsigned DEFAULT NULL,
  `suppress_repeating_alerts` tinyint DEFAULT NULL,
  `alert_once_per_hours` tinyint DEFAULT NULL,
  `sens_age_last_cdr_gt` int unsigned DEFAULT NULL,
  `sens_packet_loss_gt` int unsigned DEFAULT NULL,
  `sens_sqlqueue_size_gt` int unsigned DEFAULT NULL,
  `sens_memory_res_mb_gt` int unsigned DEFAULT NULL,
  `sens_calls_gt` int unsigned DEFAULT NULL,
  `sens_uptime_decrease` tinyint DEFAULT NULL,
  `sens_select_sensors` varchar(1024) DEFAULT NULL,
  `sens_always_send_status` tinyint DEFAULT NULL,
  `sens_connectivity_problems` tinyint DEFAULT NULL,
  `sens_connectivity_problems_gt` int unsigned DEFAULT NULL,
  `fraud_whitelist_number` text,
  `fraud_blacklist_number` text,
  `fraud_whitelist_ip` text,
  `fraud_blacklist_ip` text,
  `fraud_whitelist_number_2` text,
  `fraud_blacklist_number_2` text,
  `fraud_whitelist_ip_2` text,
  `fraud_blacklist_ip_2` text,
  `fraud_number_condition_12` enum('and','or','both_directions') DEFAULT NULL,
  `fraud_ip_condition_12` enum('and','or','both_directions') DEFAULT NULL,
  `fraud_whitelist_ua` text,
  `fraud_use_domain` tinyint DEFAULT NULL,
  `fraud_whitelist_domain` text,
  `fraud_blacklist_domain` text,
  `fraud_concurent_calls_limit` int DEFAULT NULL,
  `fraud_concurent_calls_limit_local` int DEFAULT NULL,
  `fraud_concurent_calls_limit_international` int DEFAULT NULL,
  `fraud_filter_international` tinyint DEFAULT NULL,
  `fraud_by_ip` enum('src','dst','both') DEFAULT NULL,
  `fraud_rcc_by` enum('source_ip','source_number','rtp_stream_ip','rtp_stream_ip_group','summary') DEFAULT NULL,
  `fraud_rc_by` enum('source_ip','destination_ip') DEFAULT NULL,
  `fraud_type_change_location` enum('country','continent') DEFAULT NULL,
  `fraud_change_ip` tinyint DEFAULT NULL,
  `fraud_change_ua` tinyint DEFAULT NULL,
  `fraud_print_ua` tinyint DEFAULT NULL,
  `fraud_change_location_ok` text,
  `fraud_dest_location` text,
  `fraud_dest_prefixes` text,
  `fraud_interval_length` int DEFAULT NULL,
  `fraud_interval_limit` int DEFAULT NULL,
  `fraud_include_session_canceled` tinyint DEFAULT NULL,
  `fraud_register_only_with_response` tinyint DEFAULT NULL,
  `fraud_suppress_repeating_alerts` tinyint DEFAULT NULL,
  `fraud_alert_once_per_hours` tinyint DEFAULT NULL,
  `fraud_use_sip_packet_types` tinyint DEFAULT NULL,
  `fraud_sip_packet_types` varchar(1024) DEFAULT NULL,
  `fraud_bill_by_ip` tinyint DEFAULT NULL,
  `fraud_bill_by_number` tinyint DEFAULT NULL,
  `fraud_bill_by_domain` tinyint DEFAULT NULL,
  `fraud_bill_quota_hour` float DEFAULT NULL,
  `fraud_bill_quota_day` float DEFAULT NULL,
  `fraud_bill_quota_week` float DEFAULT NULL,
  `fraud_bill_quota_month` float DEFAULT NULL,
  `fraud_bill_quota_operator_hour` float DEFAULT NULL,
  `fraud_bill_quota_operator_day` float DEFAULT NULL,
  `fraud_bill_quota_operator_week` float DEFAULT NULL,
  `fraud_bill_quota_operator_month` float DEFAULT NULL,
  `fraud_bill_quota_summary` tinyint DEFAULT NULL,
  `fraud_bill_limit` float DEFAULT NULL,
  `fraud_store_pcaps` tinyint(1) DEFAULT NULL,
  `fraud_store_pcaps_to_path` varchar(1024) DEFAULT NULL,
  `reg_ok_register_from` int unsigned DEFAULT NULL,
  `reg_ok_register_to` int unsigned DEFAULT NULL,
  `reg_ok_register_from_to_neg` tinyint DEFAULT NULL,
  `reg_include_to_domain` tinyint DEFAULT NULL,
  `reg_unregister_time_sec_ge` int unsigned DEFAULT NULL,
  `reg_failed_occurences_ge` int unsigned DEFAULT NULL,
  `reg_ua` text,
  `reg_ua_neg` tinyint DEFAULT NULL,
  `reg_register_time_sec_le` int unsigned DEFAULT NULL,
  `reg_interval_limit` int unsigned DEFAULT NULL,
  `reg_interval_length_sec` int unsigned DEFAULT NULL,
  `reg_rrd_avg_ms_ge` int unsigned DEFAULT NULL,
  `reg_list_type` int unsigned DEFAULT NULL,
  `sip_msg_type` set('options','subscribe','notify') DEFAULT NULL,
  `sip_msg_group_by_ip` enum('src','dst') DEFAULT NULL,
  `sip_msg_group_by_response_number` tinyint unsigned DEFAULT NULL,
  `sip_msg_qualify_default` tinyint unsigned DEFAULT NULL,
  `sip_msg_qualify_limit` int unsigned DEFAULT NULL,
  `sip_msg_ok_responses` varchar(1024) DEFAULT NULL,
  `sip_msg_data_source` enum('active','stored') DEFAULT NULL,
  `sip_msg_interval_limit` int unsigned DEFAULT NULL,
  `sip_msg_interval_length_min` smallint unsigned DEFAULT NULL,
  `sip_msg_interval_limit_by` enum('ip','total') DEFAULT NULL,
  `ccd_check_interval_minutes` smallint unsigned DEFAULT NULL,
  `ccd_perc_drop_limit` tinyint unsigned DEFAULT NULL,
  `ccd_abs_drop_limit` int unsigned DEFAULT NULL,
  `ccd_drop_limit_cond` enum('or','and') DEFAULT NULL,
  `ccd_ignore_if_cc_lt` int unsigned DEFAULT NULL,
  `cmp_filters_type_diff` enum('f2_gt_f1','f2_lt_f1','f2_ne_f1') DEFAULT NULL,
  `cmp_filters_perc_limit` tinyint unsigned DEFAULT NULL,
  `cmp_filters_abs_limit` int unsigned DEFAULT NULL,
  `cmp_filters_limit_cond` enum('or','and') DEFAULT NULL,
  `cmp_filters_ignore_if_f1_lt` int unsigned DEFAULT NULL,
  `cmp_filters_filter1_name` varchar(1024) DEFAULT NULL,
  `cmp_filters_filter2_name` varchar(1024) DEFAULT NULL,
  `ext_script_vars` text,
  `only_connected` tinyint DEFAULT NULL,
  `international_prefixes` varchar(256) DEFAULT NULL,
  `international_number_min_length` tinyint unsigned DEFAULT NULL,
  `international_number_min_length_prefixes_strict` tinyint unsigned DEFAULT NULL,
  `country_code_for_local_numbers` char(5) DEFAULT NULL,
  `enable_check_napa_without_prefix` tinyint unsigned DEFAULT NULL,
  `min_length_napa_without_prefix` tinyint unsigned DEFAULT NULL,
  `skip_prefixes` varchar(256) DEFAULT NULL,
  `skip_prefixes_only_one` tinyint DEFAULT NULL,
  `cb_ip_groups_id` int DEFAULT NULL,
  `ip` text,
  `cb_number_groups_id` int DEFAULT NULL,
  `number` text,
  `cb_email_groups_id` int DEFAULT NULL,
  `email` text,
  `cdr_report_in_attachment` tinyint DEFAULT NULL,
  `cdr_report_max_lines_in_body` int DEFAULT NULL,
  `cdr_recap_report_in_attachment` tinyint DEFAULT NULL,
  `csv_attachment_format` enum('csv_plain','csv_zip','ods') DEFAULT NULL,
  `summary_in_subject` tinyint DEFAULT NULL,
  `note` text,
  `disable` tinyint DEFAULT NULL,
  `at_day_of_week` char(20) DEFAULT NULL,
  `at_hour_of_day_from` tinyint unsigned DEFAULT NULL,
  `at_hour_of_day_to` tinyint unsigned DEFAULT NULL,
  `disable_hyperlinks` tinyint DEFAULT NULL,
  `add_note2email` tinyint DEFAULT NULL,
  `send_if` tinyint DEFAULT '0',
  `whitelist_ip` text,
  `blacklist_ip` text,
  `whitelist_ip_2` text,
  `blacklist_ip_2` text,
  `ip_condition_12` enum('and','or','both_directions') DEFAULT NULL,
  `config_filter_cdr` text,
  `config_filter_cdr_2` text,
  `config_filter_message` text,
  `config_filter_message_2` text,
  `config_filter_register` text,
  `data` text,
  `last_run_at` datetime DEFAULT NULL,
  `external_script` varchar(256) DEFAULT NULL,
  `external_script_parameters_via_tmp_file` tinyint unsigned DEFAULT NULL,
  `custom_columns_enable` tinyint DEFAULT NULL,
  `custom_columns_after_std` tinyint DEFAULT NULL,
  `custom_columns_config` text,
  `owner_uid` int DEFAULT NULL,
  `owner_uid_custom_login` int DEFAULT NULL,
  `owner_name` varchar(128) DEFAULT NULL,
  `private` tinyint(1) DEFAULT NULL,
  `use_user_restriction` tinyint(1) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__alerts__cb_ip_groups` (`cb_ip_groups_id`),
  KEY `fk__alerts__cb_number_groups` (`cb_number_groups_id`),
  KEY `fk__alerts__cb_email_groups` (`cb_email_groups_id`),
  KEY `fk__alerts__cdr_custom_headers__ipe` (`ipe_cdr_custom_headers_id`),
  KEY `fk__alerts__cb_ip_groups__rtp_ip` (`cb_rtp_ip_groups_id`),
  KEY `fk__alerts__users` (`owner_uid`),
  CONSTRAINT `fk__alerts__cb_email_groups` FOREIGN KEY (`cb_email_groups_id`) REFERENCES `cb_email_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts__cb_ip_groups` FOREIGN KEY (`cb_ip_groups_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts__cb_ip_groups__rtp_ip` FOREIGN KEY (`cb_rtp_ip_groups_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts__cb_number_groups` FOREIGN KEY (`cb_number_groups_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts__cdr_custom_headers__ipe` FOREIGN KEY (`ipe_cdr_custom_headers_id`) REFERENCES `cdr_custom_headers` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk__alerts__users` FOREIGN KEY (`owner_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `billing_customer_assignment` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `id_billing` int DEFAULT NULL,
  `description` text,
  `international_prefixes` varchar(256) DEFAULT NULL,
  `international_number_min_length` tinyint DEFAULT NULL,
  `international_number_min_length_prefixes_strict` tinyint DEFAULT NULL,
  `country_code_for_local_numbers` char(5) DEFAULT NULL,
  `enable_check_napa_without_prefix` tinyint DEFAULT NULL,
  `min_length_napa_without_prefix` tinyint DEFAULT NULL,
  `skip_prefixes` varchar(256) DEFAULT NULL,
  `skip_prefixes_only_one` tinyint DEFAULT NULL,
  `limitation_for_sensors` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`),
  KEY `fk__billing_customer_assignment__billing` (`id_billing`),
  CONSTRAINT `fk__billing_customer_assignment__billing` FOREIGN KEY (`id_billing`) REFERENCES `billing` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_operator_assignment` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(45) NOT NULL,
  `id_billing` int DEFAULT NULL,
  `description` text,
  `international_prefixes` varchar(256) DEFAULT NULL,
  `international_number_min_length` tinyint DEFAULT NULL,
  `international_number_min_length_prefixes_strict` tinyint DEFAULT NULL,
  `country_code_for_local_numbers` char(5) DEFAULT NULL,
  `enable_check_napa_without_prefix` tinyint DEFAULT NULL,
  `min_length_napa_without_prefix` tinyint DEFAULT NULL,
  `skip_prefixes` varchar(256) DEFAULT NULL,
  `skip_prefixes_only_one` tinyint DEFAULT NULL,
  `limitation_for_sensors` tinyint DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `name` (`name`),
  KEY `fk__billing_operator_assignment__billing` (`id_billing`),
  CONSTRAINT `fk__billing_operator_assignment__billing` FOREIGN KEY (`id_billing`) REFERENCES `billing` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_rule` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_billing` int NOT NULL,
  `name` varchar(45) NOT NULL,
  `prefix_number` varchar(32) DEFAULT NULL,
  `fixed_number` varchar(32) DEFAULT NULL,
  `regex_number` varchar(1024) DEFAULT NULL,
  `override_default_peak_offpeak` tinyint DEFAULT NULL,
  `peak_starts_hour` tinyint unsigned DEFAULT NULL,
  `peak_starts_minute` tinyint unsigned DEFAULT NULL,
  `peak_ends_hour` tinyint unsigned DEFAULT NULL,
  `peak_ends_minute` tinyint unsigned DEFAULT NULL,
  `weekend_start` tinyint unsigned DEFAULT NULL,
  `price` decimal(16,8) DEFAULT NULL,
  `price_peak` decimal(16,8) DEFAULT NULL,
  `toll_free` tinyint DEFAULT NULL,
  `t1` int NOT NULL,
  `t2` int NOT NULL,
  `use_for_number_format` enum('original','normalized','both') DEFAULT NULL,
  `use_for_number_type` enum('local','international','both') DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_unique_name_number` (`id_billing`,`name`,`prefix_number`,`fixed_number`),
  CONSTRAINT `fk__billing_rule__billing` FOREIGN KEY (`id_billing`) REFERENCES `billing` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `audit_log` (
  `id` int NOT NULL AUTO_INCREMENT,
  `at` datetime DEFAULT NULL,
  `uid` int DEFAULT NULL,
  `user_name` char(128) DEFAULT NULL,
  `activity` smallint DEFAULT NULL,
  `reason` text,
  `cdr_id` bigint unsigned DEFAULT NULL,
  `filter_data` text,
  PRIMARY KEY (`id`),
  KEY `at` (`at`),
  KEY `fk__audit_log__users` (`uid`),
  CONSTRAINT `fk__audit_log__users` FOREIGN KEY (`uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `user_groups` (
  `id_user` int NOT NULL DEFAULT '0',
  `id_group` int NOT NULL DEFAULT '0',
  KEY `id_user` (`id_user`),
  KEY `id_group` (`id_group`),
  CONSTRAINT `user_groups_ibfk_1` FOREIGN KEY (`id_user`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `user_groups_ibfk_2` FOREIGN KEY (`id_group`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `user_selections` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_user` int DEFAULT NULL,
  `id_user_custom_login` int DEFAULT NULL,
  `user_name` varchar(128) DEFAULT NULL,
  `type_selection` enum('cdr') DEFAULT 'cdr',
  `name` varchar(128) DEFAULT NULL,
  `private` tinyint(1) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `idx_user_type_name` (`id_user`,`id_user_custom_login`,`user_name`,`type_selection`,`name`),
  CONSTRAINT `fk__user_selections__users` FOREIGN KEY (`id_user`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `users_history` (
  `user_id` int NOT NULL,
  `time` datetime NOT NULL,
  `type` enum('login','relogin','bad_login','bad_relogin','password_change','block','unblock','secret2fa_change') NOT NULL,
  `bad_login_reason` enum('none','bad_password','blocked_address','blocked_account','bad_2facode') NOT NULL,
  `addr` varchar(128) NOT NULL,
  `user_agent` varchar(1024) DEFAULT NULL,
  `reason` varchar(1024) DEFAULT NULL,
  `repeat_counter` int unsigned DEFAULT NULL,
  PRIMARY KEY (`user_id`,`time`,`type`,`bad_login_reason`,`addr`),
  CONSTRAINT `fk__users_history__users` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `users_sensors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `user_id` int DEFAULT NULL,
  `sensor_id` int unsigned DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__users_sensors__users` (`user_id`),
  KEY `fk__users_sensors__sensors` (`sensor_id`),
  CONSTRAINT `fk__users_sensors__sensors` FOREIGN KEY (`sensor_id`) REFERENCES `sensors` (`id_sensor`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__users_sensors__users` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports` (
  `id` int NOT NULL AUTO_INCREMENT,
  `report_type` tinyint NOT NULL,
  `report_last_days` smallint DEFAULT '1',
  `report_whole_month` enum('current','previous') DEFAULT NULL,
  `maximum_oldest_cdr_hour` int DEFAULT NULL,
  `maximum_oldest_cdr_min` int DEFAULT NULL,
  `data_table` enum('cdr','message') DEFAULT NULL,
  `descr` text NOT NULL,
  `at_or_every` enum('at','every') DEFAULT NULL,
  `at_hour` int DEFAULT NULL,
  `at_min` int DEFAULT NULL,
  `at_day_of_week` char(20) DEFAULT NULL,
  `at_day_of_month` tinyint DEFAULT NULL,
  `every_min` int DEFAULT NULL,
  `every_interval_offset_min` int DEFAULT NULL,
  `at_hour_of_day_from` tinyint unsigned DEFAULT NULL,
  `at_hour_of_day_to` tinyint unsigned DEFAULT NULL,
  `mos_lt` float DEFAULT NULL,
  `mos_side` tinyint DEFAULT NULL,
  `mos_xr_avg_lt` float DEFAULT NULL,
  `mos_xr_avg_side` tinyint DEFAULT NULL,
  `mos_xr_min_lt` float DEFAULT NULL,
  `mos_xr_min_side` tinyint DEFAULT NULL,
  `mos_silence_avg_lt` float DEFAULT NULL,
  `mos_silence_avg_side` tinyint DEFAULT NULL,
  `mos_silence_min_lt` float DEFAULT NULL,
  `mos_silence_min_side` tinyint DEFAULT NULL,
  `mos_lqo_caller_lt` float DEFAULT NULL,
  `mos_lqo_called_lt` float DEFAULT NULL,
  `packets_lost_perc_gt` decimal(5,2) DEFAULT NULL,
  `packets_lost_side` tinyint DEFAULT NULL,
  `jitter_gt` double DEFAULT NULL,
  `jitter_side` tinyint DEFAULT NULL,
  `delay_limit_ge` int DEFAULT NULL,
  `delay_count_gt` int DEFAULT NULL,
  `delay_side` tinyint DEFAULT NULL,
  `silence_gt` int DEFAULT NULL,
  `silence_end_gt` int DEFAULT NULL,
  `silence_side` tinyint DEFAULT NULL,
  `clipping_gt` int DEFAULT NULL,
  `clipping_side` int DEFAULT NULL,
  `cb_rtp_ip_groups_id` int DEFAULT NULL,
  `rtp_ip` text,
  `duration_gt` int DEFAULT NULL,
  `pdd_gt` int DEFAULT NULL,
  `pdd_lt` int DEFAULT NULL,
  `one_way` tinyint DEFAULT NULL,
  `without_stream` tinyint DEFAULT NULL,
  `cb_pmd_proxy_ip_groups_id` int DEFAULT NULL,
  `pmd_proxy_ip` varchar(256) DEFAULT NULL,
  `pmd_mos_border_1` float DEFAULT NULL,
  `pmd_mos_border_2` float DEFAULT NULL,
  `pmd_cdr_custom_headers_id` int DEFAULT NULL,
  `pmd_detail` tinyint DEFAULT NULL,
  `cdr_sum_type` varchar(100) DEFAULT NULL,
  `group_pref_type` enum('larger','smaller') DEFAULT NULL,
  `group_pref_by_filter` tinyint DEFAULT NULL,
  `cdr_sum_columns` varchar(2048) DEFAULT NULL,
  `cdr_sum_sort_by` varchar(100) DEFAULT NULL,
  `cdr_sum_sort_dir` char(10) DEFAULT NULL,
  `cdr_sum_max_rows` smallint unsigned DEFAULT NULL,
  `cc_aggreg_type` tinyint unsigned DEFAULT NULL,
  `cc_interval_type` tinyint unsigned DEFAULT NULL,
  `cc_interval_agregation` smallint unsigned DEFAULT NULL,
  `cc_interval_count` int unsigned DEFAULT NULL,
  `cc_interval_days_of_week` char(20) DEFAULT NULL,
  `chart_enable_shadow` tinyint DEFAULT NULL,
  `call_problems_type` varchar(100) DEFAULT NULL,
  `call_problems_charts` tinyint DEFAULT NULL,
  `call_problems_charts_width` smallint DEFAULT NULL,
  `call_problems_charts_height` smallint DEFAULT NULL,
  `call_problems_charts_scale` float DEFAULT NULL,
  `call_problems_charts_3d` tinyint DEFAULT NULL,
  `call_problems_charts_3d_width` smallint DEFAULT NULL,
  `call_problems_charts_3d_height` smallint DEFAULT NULL,
  `call_problems_charts_3d_scale` float DEFAULT NULL,
  `call_problems_charts_left_aligned` tinyint DEFAULT NULL,
  `call_problems_repeat_header` tinyint DEFAULT NULL,
  `send_pdf` tinyint DEFAULT NULL,
  `chart_pdf_image_format` tinyint DEFAULT NULL,
  `pdf_page_orientation` tinyint DEFAULT NULL,
  `cb_ip_groups_id` int DEFAULT NULL,
  `ip` text,
  `cb_number_groups_id` int DEFAULT NULL,
  `number` text,
  `cb_email_groups_id` int DEFAULT NULL,
  `email` text,
  `cdr_report_in_attachment` tinyint DEFAULT NULL,
  `cdr_report_max_lines_in_body` int DEFAULT NULL,
  `csv_attachment_format` enum('csv_plain','csv_zip','ods') DEFAULT NULL,
  `note` text,
  `disable` tinyint DEFAULT NULL,
  `disable_hyperlinks` tinyint DEFAULT NULL,
  `add_note2email` tinyint DEFAULT NULL,
  `send_if` tinyint DEFAULT '0',
  `config_filter_cdr` text,
  `config_filter_message` text,
  `last_run_at` datetime DEFAULT NULL,
  `custom_columns_enable` tinyint DEFAULT NULL,
  `custom_columns_after_std` tinyint DEFAULT NULL,
  `custom_columns_config` text,
  `cdr_trends_comp_chart_config` text,
  `alerts_include_ids` text,
  `alerts_exclude_ids` text,
  `timezone` varchar(200) DEFAULT NULL,
  `owner_uid` int DEFAULT NULL,
  `owner_uid_custom_login` int DEFAULT NULL,
  `owner_name` varchar(128) DEFAULT NULL,
  `private` tinyint(1) DEFAULT NULL,
  `use_user_restriction` tinyint(1) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__daily_reports__cb_ip_groups__pmd` (`cb_pmd_proxy_ip_groups_id`),
  KEY `fk__daily_reports__cdr_custom_headers__pmd` (`pmd_cdr_custom_headers_id`),
  KEY `fk__daily_reports__cb_ip_groups` (`cb_ip_groups_id`),
  KEY `fk__daily_reports__cb_number_groups` (`cb_number_groups_id`),
  KEY `fk__daily_reports__cb_email_groups` (`cb_email_groups_id`),
  KEY `fk__daily_reports__cb_ip_groups__rtp_ip` (`cb_rtp_ip_groups_id`),
  KEY `fk__daily_reports__users` (`owner_uid`),
  CONSTRAINT `fk__daily_reports__cb_email_groups` FOREIGN KEY (`cb_email_groups_id`) REFERENCES `cb_email_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__cb_ip_groups` FOREIGN KEY (`cb_ip_groups_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__cb_ip_groups__pmd` FOREIGN KEY (`cb_pmd_proxy_ip_groups_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__cb_ip_groups__rtp_ip` FOREIGN KEY (`cb_rtp_ip_groups_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__cb_number_groups` FOREIGN KEY (`cb_number_groups_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__cdr_custom_headers__pmd` FOREIGN KEY (`pmd_cdr_custom_headers_id`) REFERENCES `cdr_custom_headers` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports__users` FOREIGN KEY (`owner_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tracker_category_user` (
  `id` int NOT NULL AUTO_INCREMENT,
  `category_id` int NOT NULL,
  `user_uid` int NOT NULL,
  `description` text,
  `auth_write_ticket` tinyint DEFAULT NULL,
  `auth_delete_ticket` tinyint DEFAULT NULL,
  `auth_new_comment` tinyint DEFAULT NULL,
  `auth_write_comment` tinyint DEFAULT NULL,
  `auth_delete_comment` tinyint DEFAULT NULL,
  `auth_new_attachment` tinyint DEFAULT NULL,
  `auth_write_attachment` tinyint DEFAULT NULL,
  `auth_delete_attachment` tinyint DEFAULT NULL,
  `created_uid` int DEFAULT NULL,
  `created_user_name` char(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  `changed_uid` int DEFAULT NULL,
  `changed_user_name` char(128) DEFAULT NULL,
  `changed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__tracker_category_user_category` (`category_id`),
  KEY `fk__tracker_category_user__users__user` (`user_uid`),
  KEY `fk__tracker_category_user__users__created` (`created_uid`),
  KEY `fk__tracker_category_user__users__changed` (`changed_uid`),
  CONSTRAINT `fk__tracker_category_user__users__changed` FOREIGN KEY (`changed_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_category_user__users__created` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_category_user__users__user` FOREIGN KEY (`user_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_category_user_category` FOREIGN KEY (`category_id`) REFERENCES `tracker_category` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tracker_ticket` (
  `id` int NOT NULL AUTO_INCREMENT,
  `title` varchar(255) DEFAULT NULL,
  `description` text,
  `status_id` int DEFAULT NULL,
  `category_id` int DEFAULT NULL,
  `priority` tinyint DEFAULT NULL,
  `assigned_uid` int DEFAULT NULL,
  `deadline` datetime DEFAULT NULL,
  `created_uid` int DEFAULT NULL,
  `created_user_name` char(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  `changed_uid` int DEFAULT NULL,
  `changed_user_name` char(128) DEFAULT NULL,
  `changed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `title` (`title`),
  KEY `priority` (`priority`),
  KEY `deadline` (`deadline`),
  KEY `created_at` (`created_at`),
  KEY `fk__tracker_ticket__status` (`status_id`),
  KEY `fk__tracker_ticket__category` (`category_id`),
  KEY `fk__tracker_ticket__users__assigned` (`assigned_uid`),
  KEY `fk__tracker_ticket__users__created` (`created_uid`),
  KEY `fk__tracker_ticket__users__changed` (`changed_uid`),
  CONSTRAINT `fk__tracker_ticket__category` FOREIGN KEY (`category_id`) REFERENCES `tracker_category` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket__status` FOREIGN KEY (`status_id`) REFERENCES `tracker_status` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket__users__assigned` FOREIGN KEY (`assigned_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket__users__changed` FOREIGN KEY (`changed_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket__users__created` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `cdr_note` (
  `id` int NOT NULL AUTO_INCREMENT,
  `cdr_id` bigint unsigned NOT NULL,
  `note` text,
  `attachment_name` varchar(256) DEFAULT NULL,
  `attachment_size` int DEFAULT NULL,
  `attachment_type` varchar(256) DEFAULT NULL,
  `attachment_content` mediumblob,
  `attachment_th_size` int DEFAULT NULL,
  `attachment_th_content` mediumblob,
  `created_uid` int DEFAULT NULL,
  `created_user_name` varchar(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  `changed_uid` int DEFAULT NULL,
  `changed_user_name` varchar(128) DEFAULT NULL,
  `changed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__cdr_comment__users__created` (`created_uid`),
  KEY `fk__cdr_comment__users__changed` (`changed_uid`),
  CONSTRAINT `fk__cdr_comment__users__changed` FOREIGN KEY (`changed_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__cdr_comment__users__created` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `custom_config` (
  `id` int NOT NULL AUTO_INCREMENT,
  `subsystem` varchar(256) DEFAULT NULL,
  `parameter` varchar(256) DEFAULT NULL,
  `user_id` int DEFAULT NULL,
  `user_id_custom_login` int DEFAULT NULL,
  `priv` tinyint DEFAULT NULL,
  `user_ids` text,
  `user_ids_edit` tinyint DEFAULT NULL,
  `group_ids` text,
  `group_ids_edit` tinyint DEFAULT NULL,
  `name` varchar(256) DEFAULT NULL,
  `config` mediumtext,
  PRIMARY KEY (`id`),
  KEY `fk__custom_config__users` (`user_id`),
  CONSTRAINT `fk__custom_config__users` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_fraud` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `descr` varchar(256) DEFAULT NULL,
  `gui_timezone` tinyint DEFAULT NULL,
  `concurent_calls_limit` int DEFAULT NULL,
  `concurent_calls_limit_local` int DEFAULT NULL,
  `concurent_calls_limit_international` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_fraud__alerts` (`alerts_id`),
  CONSTRAINT `fk__alerts_fraud__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_groups` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `type` enum('number_whitelist','number_blacklist','ip_whitelist','ip_blacklist','number_whitelist_2','number_blacklist_2','ip_whitelist_2','ip_blacklist_2','ua_whitelist','domain_whitelist','domain_blacklist') DEFAULT NULL,
  `number_group_id` int DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  `ua_group_id` int DEFAULT NULL,
  `domain_group_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_groups__alerts` (`alerts_id`),
  KEY `fk__alerts_groups__cb_number_groups` (`number_group_id`),
  KEY `fk__alerts_groups__cb_ip_groups` (`ip_group_id`),
  KEY `fk__alerts_groups__cb_ua_groups` (`ua_group_id`),
  KEY `fk__alerts_groups__cb_domain_groups` (`domain_group_id`),
  CONSTRAINT `fk__alerts_groups__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups__cb_domain_groups` FOREIGN KEY (`domain_group_id`) REFERENCES `cb_domain_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups__cb_number_groups` FOREIGN KEY (`number_group_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups__cb_ua_groups` FOREIGN KEY (`ua_group_id`) REFERENCES `cb_ua_groups` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_groups_last` (
  `alerts_id` int NOT NULL,
  `group_type` enum('sip_src','sip_src_group','sip_dst','sip_dst_group','number_src','number_src_group') DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `number` varchar(128) DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  `number_group_id` int DEFAULT NULL,
  `at` datetime NOT NULL,
  `value` double DEFAULT NULL,
  `sent` tinyint DEFAULT NULL,
  KEY `alerts_ip` (`alerts_id`,`group_type`,`ip`,`at`),
  KEY `alerts_number` (`alerts_id`,`group_type`,`number`,`at`),
  KEY `alerts_ip_group` (`alerts_id`,`group_type`,`ip_group_id`,`at`),
  KEY `alerts_number_group` (`alerts_id`,`group_type`,`number_group_id`,`at`),
  KEY `fk__alerts_groups_last__cb_ip_groups` (`ip_group_id`),
  KEY `fk__alerts_groups_last__cb_number_groups` (`number_group_id`),
  CONSTRAINT `fk__alerts_groups_last__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups_last__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups_last__cb_number_groups` FOREIGN KEY (`number_group_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_groups_mute` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `group_type` enum('sip_src','sip_src_group','sip_dst','sip_dst_group','number_src','number_src_group') DEFAULT NULL,
  `ip` int unsigned DEFAULT NULL,
  `number` varchar(128) DEFAULT NULL,
  `ip_group_id` int DEFAULT NULL,
  `number_group_id` int DEFAULT NULL,
  `mute_to` datetime DEFAULT NULL,
  `mute_permanent` tinyint DEFAULT NULL,
  `descr` text,
  `disable` tinyint DEFAULT NULL,
  `created_uid` int DEFAULT NULL,
  `created_user_name` varchar(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `alert_ip` (`alerts_id`,`group_type`,`ip`),
  KEY `alert_number` (`alerts_id`,`group_type`,`number`),
  KEY `alert_ip_group` (`alerts_id`,`group_type`,`ip_group_id`),
  KEY `alert_number_group` (`alerts_id`,`group_type`,`number_group_id`),
  KEY `fk__alerts_groups_mute__cb_ip_groups` (`ip_group_id`),
  KEY `fk__alerts_groups_mute__cb_number_groups` (`number_group_id`),
  KEY `fk__alerts_groups_mute__users` (`created_uid`),
  CONSTRAINT `fk__alerts_groups_mute__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups_mute__cb_ip_groups` FOREIGN KEY (`ip_group_id`) REFERENCES `cb_ip_groups` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups_mute__cb_number_groups` FOREIGN KEY (`number_group_id`) REFERENCES `cb_number_groups` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_groups_mute__users` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_mute` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `mute_to` datetime NOT NULL,
  `descr` text,
  `disable` tinyint DEFAULT NULL,
  `created_uid` int DEFAULT NULL,
  `created_user_name` varchar(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_mute__alerts` (`alerts_id`),
  KEY `fk__alerts_mute__users` (`created_uid`),
  CONSTRAINT `fk__alerts_mute__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_mute__users` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_reg_filters` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `descr` varchar(256) DEFAULT NULL,
  `reg_ok_register_from` int unsigned DEFAULT NULL,
  `reg_ok_register_to` int unsigned DEFAULT NULL,
  `reg_ok_register_from_to_neg` tinyint DEFAULT NULL,
  `config_filter_register` text,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_reg_filters__alerts` (`alerts_id`),
  CONSTRAINT `fk__alerts_reg_filters__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_sended` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `subject` text,
  `content` mediumtext,
  `last_cdr_id` bigint unsigned DEFAULT NULL,
  `last_fraud_alert_info_id` bigint unsigned DEFAULT NULL,
  `last_sip_msg_id` bigint unsigned DEFAULT NULL,
  `last_sip_msg_time` datetime DEFAULT NULL,
  `send_time` datetime DEFAULT NULL,
  `send_email` text,
  `alert_data` text,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_sended__alerts` (`alerts_id`),
  CONSTRAINT `fk__alerts_sended__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_telegram_chats` (
  `alerts_id` int NOT NULL,
  `telegram_chats_id` int DEFAULT NULL,
  KEY `fk__alerts_telegram_chats__alerts` (`alerts_id`),
  KEY `fk__alerts_telegram_chats__telegram_chats` (`telegram_chats_id`),
  CONSTRAINT `fk__alerts_telegram_chats__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_telegram_chats__telegram_chats` FOREIGN KEY (`telegram_chats_id`) REFERENCES `telegram_chats` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_trends` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_id` int NOT NULL,
  `descr` varchar(256) DEFAULT NULL,
  `trend_type` varchar(100) DEFAULT NULL,
  `trend_params` mediumtext,
  `compare_offset_days_type` char(20) DEFAULT NULL,
  `compare_offset_days` smallint unsigned DEFAULT NULL,
  `compare_scatter_days` smallint unsigned DEFAULT NULL,
  `compare_scatter_hours` smallint unsigned DEFAULT NULL,
  `compare_scatter_same_day_type` tinyint unsigned DEFAULT NULL,
  `float_avg_enable` tinyint unsigned DEFAULT NULL,
  `float_avg_intervals` smallint unsigned DEFAULT NULL,
  `compare_type` char(20) DEFAULT NULL,
  `compare_limit_inc` smallint unsigned DEFAULT NULL,
  `compare_limit_dec` smallint unsigned DEFAULT NULL,
  `compare_limit_abs_inc` int unsigned DEFAULT NULL,
  `compare_limit_abs_dec` int unsigned DEFAULT NULL,
  `limit_abs_high` int unsigned DEFAULT NULL,
  `limit_abs_low` int unsigned DEFAULT NULL,
  `minimum_count_all` int unsigned DEFAULT NULL,
  `minimum_count_connected` int unsigned DEFAULT NULL,
  `ip_whitelist` text,
  `ip_blacklist` text,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_trends__alerts` (`alerts_id`),
  CONSTRAINT `fk__alerts_trends__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_users_groups` (
  `alerts_id` int NOT NULL,
  `type` enum('user_r','group_r','user_w','group_w') DEFAULT NULL,
  `user_id` int DEFAULT NULL,
  `group_id` int DEFAULT NULL,
  KEY `fk__alerts_users_groups__alerts` (`alerts_id`),
  KEY `fk__alerts_users_groups__users` (`user_id`),
  KEY `fk__alerts_users_groups__groups` (`group_id`),
  CONSTRAINT `fk__alerts_users_groups__alerts` FOREIGN KEY (`alerts_id`) REFERENCES `alerts` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__alerts_users_groups__groups` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__alerts_users_groups__users` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_customer_assignment_addresses` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_customer_assignment` int NOT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__billing_customer_assignment_addresses` (`id_customer_assignment`),
  CONSTRAINT `fk__billing_customer_assignment_addresses` FOREIGN KEY (`id_customer_assignment`) REFERENCES `billing_customer_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_customer_assignment_digest_usernames` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_customer_assignment` int NOT NULL,
  `digest_usernames` text,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__billing_customer_assignment_digest_usernames` (`id_customer_assignment`),
  CONSTRAINT `fk__billing_customer_assignment_digest_usernames` FOREIGN KEY (`id_customer_assignment`) REFERENCES `billing_customer_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_customer_assignment_numbers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_customer_assignment` int NOT NULL,
  `number` varchar(32) DEFAULT NULL,
  `fixed` smallint DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__billing_customer_assignment_numbers` (`id_customer_assignment`),
  CONSTRAINT `fk__billing_customer_assignment_numbers` FOREIGN KEY (`id_customer_assignment`) REFERENCES `billing_customer_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_customer_assignment_sensors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_customer_assignment` int NOT NULL,
  `id_sensor` int unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__billing_customer_assignment_sensors` (`id_customer_assignment`),
  KEY `fk__billing_customer_assignment_sensors2` (`id_sensor`),
  CONSTRAINT `fk__billing_customer_assignment_sensors` FOREIGN KEY (`id_customer_assignment`) REFERENCES `billing_customer_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__billing_customer_assignment_sensors2` FOREIGN KEY (`id_sensor`) REFERENCES `sensors` (`id_sensor`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_operator_assignment_addresses` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_operator_assignment` int NOT NULL,
  `ip` int unsigned DEFAULT NULL,
  `mask` tinyint unsigned DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__billing_operator_assignment_addresses` (`id_operator_assignment`),
  CONSTRAINT `fk__billing_operator_assignment_addresses` FOREIGN KEY (`id_operator_assignment`) REFERENCES `billing_operator_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_operator_assignment_numbers` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_operator_assignment` int NOT NULL,
  `number` varchar(32) DEFAULT NULL,
  `fixed` smallint DEFAULT NULL,
  `description` text,
  PRIMARY KEY (`id`),
  KEY `fk__billing_operator_assignment_numbers` (`id_operator_assignment`),
  CONSTRAINT `fk__billing_operator_assignment_numbers` FOREIGN KEY (`id_operator_assignment`) REFERENCES `billing_operator_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `billing_operator_assignment_sensors` (
  `id` int NOT NULL AUTO_INCREMENT,
  `id_operator_assignment` int NOT NULL,
  `id_sensor` int unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__billing_operator_assignment_sensors` (`id_operator_assignment`),
  KEY `fk__billing_operator_assignment_sensors2` (`id_sensor`),
  CONSTRAINT `fk__billing_operator_assignment_sensors` FOREIGN KEY (`id_operator_assignment`) REFERENCES `billing_operator_assignment` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__billing_operator_assignment_sensors2` FOREIGN KEY (`id_sensor`) REFERENCES `sensors` (`id_sensor`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `audit_log_relation_cdr` (
  `id` int NOT NULL AUTO_INCREMENT,
  `audit_log_id` int DEFAULT NULL,
  `cdr_id` bigint unsigned DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__audit_log_relation_cdr__audit_log` (`audit_log_id`),
  CONSTRAINT `fk__audit_log_relation_cdr__audit_log` FOREIGN KEY (`audit_log_id`) REFERENCES `audit_log` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `user_selection` (
  `id_selection` int NOT NULL,
  `select_calldate` datetime(3) NOT NULL,
  `select_id` bigint unsigned NOT NULL,
  PRIMARY KEY (`id_selection`,`select_calldate`,`select_id`),
  CONSTRAINT `fk__user_selection__user_selections` FOREIGN KEY (`id_selection`) REFERENCES `user_selections` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_cdr_trends_3d_charts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `daily_reports_id` int NOT NULL,
  `description` varchar(256) DEFAULT NULL,
  `order_int` smallint DEFAULT NULL,
  `chart_width` smallint DEFAULT NULL,
  `chart_height` smallint DEFAULT NULL,
  `chart_scale` float DEFAULT NULL,
  `enabled` tinyint DEFAULT NULL,
  `config_chart` text,
  PRIMARY KEY (`id`),
  KEY `fk__daily_reports_cdr_trends_3d_charts__daily_reports` (`daily_reports_id`),
  CONSTRAINT `fk__daily_reports_cdr_trends_3d_charts__daily_reports` FOREIGN KEY (`daily_reports_id`) REFERENCES `daily_reports` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_charts` (
  `id` int NOT NULL AUTO_INCREMENT,
  `daily_reports_id` int NOT NULL,
  `data_table` enum('cdr','message','register','sip_msg') DEFAULT NULL,
  `description` varchar(256) DEFAULT NULL,
  `order_int` smallint DEFAULT NULL,
  `previous_period` tinyint DEFAULT NULL,
  `chart_width` smallint DEFAULT NULL,
  `chart_height` smallint DEFAULT NULL,
  `enabled` tinyint DEFAULT NULL,
  `use_cache` tinyint DEFAULT NULL,
  `config_chart` text,
  PRIMARY KEY (`id`),
  KEY `fk__daily_reports_charts__daily_reports` (`daily_reports_id`),
  CONSTRAINT `fk__daily_reports_charts__daily_reports` FOREIGN KEY (`daily_reports_id`) REFERENCES `daily_reports` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_sended` (
  `id` int NOT NULL AUTO_INCREMENT,
  `daily_reports_id` int NOT NULL,
  `day` date NOT NULL,
  `subject` text,
  `content` mediumtext,
  `send_time` datetime DEFAULT NULL,
  `send_email` text,
  PRIMARY KEY (`id`),
  KEY `fk__daily_reports_sended__daily_reports` (`daily_reports_id`),
  CONSTRAINT `fk__daily_reports_sended__daily_reports` FOREIGN KEY (`daily_reports_id`) REFERENCES `daily_reports` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_telegram_chats` (
  `daily_reports_id` int NOT NULL,
  `telegram_chats_id` int DEFAULT NULL,
  KEY `fk__daily_reports_telegram_chats__daily_reports` (`daily_reports_id`),
  KEY `fk__daily_reports_telegram_chats__telegram_chats` (`telegram_chats_id`),
  CONSTRAINT `fk__daily_reports_telegram_chats__daily_reports` FOREIGN KEY (`daily_reports_id`) REFERENCES `daily_reports` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__daily_reports_telegram_chats__telegram_chats` FOREIGN KEY (`telegram_chats_id`) REFERENCES `telegram_chats` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_users_groups` (
  `daily_reports_id` int NOT NULL,
  `type` enum('user_r','group_r','user_w','group_w') DEFAULT NULL,
  `user_id` int DEFAULT NULL,
  `group_id` int DEFAULT NULL,
  KEY `fk__daily_reports_users_groups__daily_reports` (`daily_reports_id`),
  KEY `fk__daily_reports_users_groups__users` (`user_id`),
  KEY `fk__daily_reports_users_groups__groups` (`group_id`),
  CONSTRAINT `fk__daily_reports_users_groups__daily_reports` FOREIGN KEY (`daily_reports_id`) REFERENCES `daily_reports` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__daily_reports_users_groups__groups` FOREIGN KEY (`group_id`) REFERENCES `groups` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk__daily_reports_users_groups__users` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `tracker_ticket_comment` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ticket_id` int NOT NULL,
  `title` varchar(255) DEFAULT NULL,
  `description` text,
  `alert_descr` text,
  `alert_off` tinyint DEFAULT NULL,
  `attachment_name` varchar(256) DEFAULT NULL,
  `attachment_size` int DEFAULT NULL,
  `attachment_type` varchar(256) DEFAULT NULL,
  `attachment_content` mediumblob,
  `attachment_th_size` int DEFAULT NULL,
  `attachment_th_content` mediumblob,
  `created_uid` int DEFAULT NULL,
  `created_user_name` char(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  `changed_uid` int DEFAULT NULL,
  `changed_user_name` char(128) DEFAULT NULL,
  `changed_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `title` (`title`),
  KEY `fk__tracker_ticket_comment__ticket` (`ticket_id`),
  KEY `fk__tracker_ticket_comment__users__created` (`created_uid`),
  KEY `fk__tracker_ticket_comment__users__changed` (`changed_uid`),
  CONSTRAINT `fk__tracker_ticket_comment__ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tracker_ticket` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket_comment__users__changed` FOREIGN KEY (`changed_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_ticket_comment__users__created` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `alerts_cdr` (
  `alerts_sended_id` int NOT NULL,
  `cdr_id` bigint unsigned DEFAULT NULL,
  KEY `idx_cdr_id` (`cdr_id`),
  KEY `fk__alerts_cdr__alerts_sended` (`alerts_sended_id`),
  CONSTRAINT `fk__alerts_cdr__alerts_sended` FOREIGN KEY (`alerts_sended_id`) REFERENCES `alerts_sended` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_fraud_timeperiod` (
  `id` int NOT NULL AUTO_INCREMENT,
  `alerts_fraud_id` int NOT NULL,
  `timeperiod_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__alerts_fraud_timeperiod__alerts_fraud` (`alerts_fraud_id`),
  KEY `fk__alerts_fraud_timeperiod__cb_timeperiod` (`timeperiod_id`),
  CONSTRAINT `fk__alerts_fraud_timeperiod__alerts_fraud` FOREIGN KEY (`alerts_fraud_id`) REFERENCES `alerts_fraud` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__alerts_fraud_timeperiod__cb_timeperiod` FOREIGN KEY (`timeperiod_id`) REFERENCES `cb_timeperiod` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `alerts_message` (
  `alerts_sended_id` int NOT NULL,
  `message_id` bigint unsigned DEFAULT NULL,
  KEY `idx_message_id` (`message_id`),
  KEY `fk__alerts_message__alerts_sended` (`alerts_sended_id`),
  CONSTRAINT `fk__alerts_message__alerts_sended` FOREIGN KEY (`alerts_sended_id`) REFERENCES `alerts_sended` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_cdr` (
  `daily_reports_sended_id` int NOT NULL,
  `cdr_id` bigint unsigned DEFAULT NULL,
  KEY `idx_cdr_id` (`cdr_id`),
  KEY `fk__daily_reports_cdr__daily_reports_sended` (`daily_reports_sended_id`),
  CONSTRAINT `fk__daily_reports_cdr__daily_reports_sended` FOREIGN KEY (`daily_reports_sended_id`) REFERENCES `daily_reports_sended` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `daily_reports_message` (
  `daily_reports_sended_id` int NOT NULL,
  `message_id` bigint unsigned DEFAULT NULL,
  KEY `idx_message_id` (`message_id`),
  KEY `fk__daily_reports_message__daily_reports_sended` (`daily_reports_sended_id`),
  CONSTRAINT `fk__daily_reports_message__daily_reports_sended` FOREIGN KEY (`daily_reports_sended_id`) REFERENCES `daily_reports_sended` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=latin1;

CREATE TABLE `tracker_change_log` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ticket_id` int DEFAULT NULL,
  `comment_id` int DEFAULT NULL,
  `changed_uid` int DEFAULT NULL,
  `changed_user_name` char(128) DEFAULT NULL,
  `changed_at` datetime DEFAULT NULL,
  `field` char(50) DEFAULT NULL,
  `new_value` text,
  `old_value` text,
  PRIMARY KEY (`id`),
  KEY `fk__tracker_change_log__ticket` (`ticket_id`),
  KEY `fk__tracker_change_log__comment` (`comment_id`),
  KEY `fk__tracker_change_log__users` (`changed_uid`),
  CONSTRAINT `fk__tracker_change_log__comment` FOREIGN KEY (`comment_id`) REFERENCES `tracker_ticket_comment` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_change_log__ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tracker_ticket` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_change_log__users` FOREIGN KEY (`changed_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;

CREATE TABLE `tracker_ticket_relation_cdr` (
  `id` int NOT NULL AUTO_INCREMENT,
  `ticket_id` int DEFAULT NULL,
  `comment_id` int DEFAULT NULL,
  `cdr_id` bigint unsigned DEFAULT NULL,
  `created_uid` int DEFAULT NULL,
  `created_user_name` char(128) DEFAULT NULL,
  `created_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `fk__tracker_relation_cdr__ticket` (`ticket_id`),
  KEY `fk__tracker_relation_cdr__comment` (`comment_id`),
  KEY `fk__tracker_relation_cdr__users__created` (`created_uid`),
  CONSTRAINT `fk__tracker_relation_cdr__comment` FOREIGN KEY (`comment_id`) REFERENCES `tracker_ticket_comment` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_relation_cdr__ticket` FOREIGN KEY (`ticket_id`) REFERENCES `tracker_ticket` (`id`) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT `fk__tracker_relation_cdr__users__created` FOREIGN KEY (`created_uid`) REFERENCES `users` (`id`) ON DELETE RESTRICT ON UPDATE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb3;
