-- Deploy Console v2.4 - HTTP / HTTPS per deploy target
-- Run once on the DeployConsole database. Safe to run again.
-- (The console also tries to do this by itself at start-up; run this if the console log says the columns could not be added.)
USE DeployConsole;
GO
IF COL_LENGTH('dbo.tbl_ComponentTarget', 'Protocol') IS NULL
    ALTER TABLE dbo.tbl_ComponentTarget ADD Protocol NVARCHAR(5) NOT NULL
        CONSTRAINT DF_ComponentTarget_Protocol DEFAULT N'http';
GO
IF COL_LENGTH('dbo.tbl_ComponentTarget', 'CertFile') IS NULL
    ALTER TABLE dbo.tbl_ComponentTarget ADD CertFile NVARCHAR(400) NULL;
GO
IF COL_LENGTH('dbo.tbl_ComponentTarget', 'KeyFile') IS NULL
    ALTER TABLE dbo.tbl_ComponentTarget ADD KeyFile NVARCHAR(400) NULL;
GO
SELECT TargetId, Protocol, CertFile, KeyFile FROM dbo.tbl_ComponentTarget;
GO
