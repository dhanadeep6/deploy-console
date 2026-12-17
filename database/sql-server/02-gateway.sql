/* Deploy Console v2.2 upgrade - run once on console-host\sqlexpress (safe to re-run) */
USE DeployConsole;
GO
IF COL_LENGTH(N'dbo.tbl_ComponentTarget', N'GatewayPort') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD GatewayPort INT NULL;
IF COL_LENGTH(N'dbo.tbl_ComponentTarget', N'GatewayBind') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD GatewayBind NVARCHAR(20) NULL;
IF COL_LENGTH(N'dbo.tbl_ComponentTarget', N'Workers') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD Workers INT NULL;
IF COL_LENGTH(N'dbo.tbl_ComponentTarget', N'UrlPath') IS NULL ALTER TABLE dbo.tbl_ComponentTarget ADD UrlPath NVARCHAR(200) NULL;
IF COL_LENGTH(N'dbo.tbl_App', N'RemoteName') IS NULL ALTER TABLE dbo.tbl_App ADD RemoteName NVARCHAR(60) NULL;
IF COL_LENGTH(N'dbo.tbl_Server', N'ScriptsVersion') IS NULL ALTER TABLE dbo.tbl_Server ADD ScriptsVersion NVARCHAR(64) NULL;
IF COL_LENGTH(N'dbo.tbl_Server', N'ScriptsSyncedAt') IS NULL ALTER TABLE dbo.tbl_Server ADD ScriptsSyncedAt DATETIME2(0) NULL;
GO
/* allow the new 'gateway' traffic switch */
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_Tgt_Switch')
    ALTER TABLE dbo.tbl_ComponentTarget DROP CONSTRAINT CK_Tgt_Switch;
ALTER TABLE dbo.tbl_ComponentTarget ADD CONSTRAINT CK_Tgt_Switch
    CHECK (SwitchMode IN (N'gateway', N'arr-farm', N'webconfig-rule', N'none'));
GO
/* new default: keep the old slot running 60 s after the switch */
IF EXISTS (SELECT 1 FROM sys.default_constraints WHERE name = N'DF_Tgt_Drain')
    ALTER TABLE dbo.tbl_ComponentTarget DROP CONSTRAINT DF_Tgt_Drain;
ALTER TABLE dbo.tbl_ComponentTarget ADD CONSTRAINT DF_Tgt_Drain DEFAULT (60) FOR DrainSeconds;
IF EXISTS (SELECT 1 FROM sys.default_constraints WHERE name = N'DF_Tgt_Switch')
    ALTER TABLE dbo.tbl_ComponentTarget DROP CONSTRAINT DF_Tgt_Switch;
ALTER TABLE dbo.tbl_ComponentTarget ADD CONSTRAINT DF_Tgt_Switch DEFAULT (N'gateway') FOR SwitchMode;
GO
MERGE dbo.tbl_Setting AS t
USING (VALUES (N'PortBase', N'5030', N'First port the Add-application wizard suggests (gateway / blue / green blocks of 10, staging +100)'))
      AS s (SettingKey, SettingValue, Description)
ON t.SettingKey = s.SettingKey
WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, Description) VALUES (s.SettingKey, s.SettingValue, s.Description);
GO
PRINT 'v2.2 upgrade applied.';
GO
