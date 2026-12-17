/* Deploy Console v2.7 - "Remove application" (soft delete). Safe to re-run.
   The console also runs this automatically the first time you use the feature. */
USE DeployConsole;
GO
IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedAt') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedAt DATETIME2(0) NULL;
IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedBy') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedBy NVARCHAR(50) NULL;
IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionNote') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionNote NVARCHAR(500) NULL;
GO
PRINT 'v2.7 remove-application columns ready.';
