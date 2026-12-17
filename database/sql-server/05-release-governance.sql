/* =====================================================================
   Deploy Console v3.0 - Release governance (single consolidated script)
   Server   : console-host\sqlexpress
   Database : DeployConsole
   Adds     : production release requests, multi-level approvals with tokens,
              evidence documents, request timeline, version label on releases,
              Go runtime for components, v3.0 settings.
   Reads    : ApprovalDirectory.dbo.tbl_DefaultUsers (approvers)  - SELECT only, never modified
   Safe     : re-runnable. Existing tables and rows are not changed, except:
                - two NULL columns are added to dbo.tbl_Release
                - the Runtime check constraint on dbo.tbl_AppComponent is widened
                  to allow 'go' (node and python stay allowed)
   ===================================================================== */
USE DeployConsole;
GO
SET NOCOUNT ON;
GO

/* ---------------------------------------------------------------------
   1. Release requests - one per production push
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_ReleaseRequest', N'U') IS NULL
CREATE TABLE dbo.tbl_ReleaseRequest (
    RequestId        BIGINT IDENTITY(1,1) PRIMARY KEY,
    RequestNo        NVARCHAR(30)   NULL,                 -- PRR-2026-00001 (set after insert)
    AppId            INT            NOT NULL REFERENCES dbo.tbl_App(AppId),
    EnvId            INT            NOT NULL REFERENCES dbo.tbl_AppEnvironment(EnvId),
    ComponentIds     NVARCHAR(200)  NOT NULL,             -- comma list of ComponentId
    Components       NVARCHAR(500)  NOT NULL,             -- comma list of ComponentCode (display)
    Branch           NVARCHAR(150)  NOT NULL,
    CommitHash       NVARCHAR(64)   NULL,                 -- commit that was tested (optional / required by setting)
    VersionLabel     NVARCHAR(60)   NOT NULL,             -- e.g. v1.4.2
    Title            NVARCHAR(200)  NOT NULL,
    ChangeSummary    NVARCHAR(MAX)  NOT NULL,
    TestSummary      NVARCHAR(MAX)  NOT NULL,
    RollbackPlan     NVARCHAR(MAX)  NULL,
    RiskLevel        NVARCHAR(10)   NOT NULL CONSTRAINT DF_RR_Risk DEFAULT (N'Low'),
    PlannedAt        DATETIME2(0)   NULL,
    SourceServerId   INT            NULL,
    TargetServerId   INT            NULL,
    SyncMode         NVARCHAR(10)   NOT NULL CONSTRAINT DF_RR_Sync DEFAULT (N'pull'),
    SkipBuild        BIT            NOT NULL CONSTRAINT DF_RR_Skip DEFAULT (0),
    Status           NVARCHAR(20)   NOT NULL CONSTRAINT DF_RR_Status DEFAULT (N'Draft'),
        -- Draft | Pending | Approved | Rejected | Cancelled | Expired | Deploying | Deployed | Failed
    CurrentLevel     INT            NULL,
    TotalLevels      INT            NULL,
    ApprovalMode     NVARCHAR(10)   NULL,                 -- any | all (snapshot at submit)
    RequestedBy      NVARCHAR(50)   NOT NULL,             -- empid
    RequestedName    NVARCHAR(150)  NULL,
    RequestedEmail   NVARCHAR(256)  NULL,
    RequestedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_RR_ReqAt DEFAULT (SYSDATETIME()),
    UpdatedAt        DATETIME2(0)   NULL,
    SubmittedAt      DATETIME2(0)   NULL,
    DecidedAt        DATETIME2(0)   NULL,
    ApprovedUntil    DATETIME2(0)   NULL,                 -- approval must be used before this time
    JobId            BIGINT         NULL,                 -- last deploy job started from this request
    DeployAttempts   INT            NOT NULL CONSTRAINT DF_RR_Attempts DEFAULT (0),
    DeployedAt       DATETIME2(0)   NULL,
    DeployedBy       NVARCHAR(50)   NULL,
    DeployedCommit   NVARCHAR(64)   NULL,                 -- commit the job actually built
    CommitMismatch   BIT            NOT NULL CONSTRAINT DF_RR_Mismatch DEFAULT (0),
    ClosedNote       NVARCHAR(1000) NULL,
    CONSTRAINT CK_RR_Status CHECK (Status IN (N'Draft', N'Pending', N'Approved', N'Rejected', N'Cancelled', N'Expired', N'Deploying', N'Deployed', N'Failed')),
    CONSTRAINT CK_RR_Risk   CHECK (RiskLevel IN (N'Low', N'Medium', N'High')),
    CONSTRAINT CK_RR_Sync   CHECK (SyncMode IN (N'pull', N'reset', N'none'))
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RR_Status')
    CREATE INDEX IX_RR_Status ON dbo.tbl_ReleaseRequest (Status, RequestId DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RR_App')
    CREATE INDEX IX_RR_App ON dbo.tbl_ReleaseRequest (AppId, RequestId DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RR_Job')
    CREATE INDEX IX_RR_Job ON dbo.tbl_ReleaseRequest (JobId);
GO

/* ---------------------------------------------------------------------
   2. Approvals - approver snapshot taken from ApprovalDirectory.dbo.tbl_DefaultUsers
      at submit time. Level = order of tbl_DefaultUsers.sno (ascending).
      Only the SHA-256 hash of an approval token is stored.
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_ReleaseApproval', N'U') IS NULL
CREATE TABLE dbo.tbl_ReleaseApproval (
    ApprovalId       BIGINT IDENTITY(1,1) PRIMARY KEY,
    RequestId        BIGINT         NOT NULL REFERENCES dbo.tbl_ReleaseRequest(RequestId),
    ApprovalLevel    INT            NOT NULL,
    ApproverEmpId    NVARCHAR(20)   NOT NULL,
    ApproverEmail    NVARCHAR(256)  NULL,
    ApproverDesg     NVARCHAR(400)  NULL,
    ApproverDept     NVARCHAR(400)  NULL,
    Category         NVARCHAR(400)  NULL,
    SourceRowId      INT            NULL,                 -- ApprovalDirectory.dbo.tbl_DefaultUsers.id
    TokenHash        CHAR(64)       NULL,
    TokenExpiresAt   DATETIME2(0)   NULL,
    NotifiedAt       DATETIME2(0)   NULL,
    Decision         NVARCHAR(10)   NULL,                 -- Approved | Rejected | Skipped
    DecisionAt       DATETIME2(0)   NULL,
    DecisionComment  NVARCHAR(1000) NULL,
    DecisionVia      NVARCHAR(10)   NULL,                 -- token | console | system
    DecisionIp       NVARCHAR(64)   NULL,
    DecidedByName    NVARCHAR(150)  NULL,
    CONSTRAINT CK_RA_Decision CHECK (Decision IS NULL OR Decision IN (N'Approved', N'Rejected', N'Skipped'))
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RA_Request')
    CREATE INDEX IX_RA_Request ON dbo.tbl_ReleaseApproval (RequestId, ApprovalLevel);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RA_Approver')
    CREATE INDEX IX_RA_Approver ON dbo.tbl_ReleaseApproval (ApproverEmpId, Decision);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RA_Token')
    CREATE INDEX IX_RA_Token ON dbo.tbl_ReleaseApproval (TokenHash);
GO

/* ---------------------------------------------------------------------
   3. Evidence documents (test results, UAT sign-off, release notes ...)
      Files live on the console host: <console>\evidence\<year>\<RequestNo>\
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_ReleaseDocument', N'U') IS NULL
CREATE TABLE dbo.tbl_ReleaseDocument (
    DocId            BIGINT IDENTITY(1,1) PRIMARY KEY,
    RequestId        BIGINT         NOT NULL REFERENCES dbo.tbl_ReleaseRequest(RequestId),
    DocType          NVARCHAR(30)   NOT NULL,
    Stage            NVARCHAR(10)   NOT NULL CONSTRAINT DF_RD_Stage DEFAULT (N'pre'),  -- pre | post
    OriginalName     NVARCHAR(260)  NOT NULL,
    StoredPath       NVARCHAR(500)  NOT NULL,             -- relative to <console>\evidence
    SizeBytes        BIGINT         NOT NULL,
    ContentType      NVARCHAR(100)  NULL,
    Sha256           CHAR(64)       NOT NULL,
    Notes            NVARCHAR(500)  NULL,
    UploadedBy       NVARCHAR(50)   NOT NULL,
    UploadedName     NVARCHAR(150)  NULL,
    UploadedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_RD_At DEFAULT (SYSDATETIME()),
    IsDeleted        BIT            NOT NULL CONSTRAINT DF_RD_Del DEFAULT (0),
    DeletedBy        NVARCHAR(50)   NULL,
    DeletedAt        DATETIME2(0)   NULL,
    CONSTRAINT CK_RD_Stage CHECK (Stage IN (N'pre', N'post'))
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RD_Request')
    CREATE INDEX IX_RD_Request ON dbo.tbl_ReleaseDocument (RequestId, IsDeleted);
GO

/* ---------------------------------------------------------------------
   4. Request timeline
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_ReleaseEvent', N'U') IS NULL
CREATE TABLE dbo.tbl_ReleaseEvent (
    EventId          BIGINT IDENTITY(1,1) PRIMARY KEY,
    RequestId        BIGINT         NOT NULL REFERENCES dbo.tbl_ReleaseRequest(RequestId),
    EventTime        DATETIME2(0)   NOT NULL CONSTRAINT DF_RE_Time DEFAULT (SYSDATETIME()),
    Actor            NVARCHAR(50)   NULL,
    ActorName        NVARCHAR(150)  NULL,
    EventType        NVARCHAR(40)   NOT NULL,
    Details          NVARCHAR(2000) NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_RE_Request')
    CREATE INDEX IX_RE_Request ON dbo.tbl_ReleaseEvent (RequestId, EventId);
GO

/* ---------------------------------------------------------------------
   5. Version label + request link on existing release history
   --------------------------------------------------------------------- */
IF COL_LENGTH(N'dbo.tbl_Release', N'VersionLabel') IS NULL
    ALTER TABLE dbo.tbl_Release ADD VersionLabel NVARCHAR(60) NULL;
GO
IF COL_LENGTH(N'dbo.tbl_Release', N'ReleaseRequestId') IS NULL
    ALTER TABLE dbo.tbl_Release ADD ReleaseRequestId BIGINT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Rel_Job')
    CREATE INDEX IX_Rel_Job ON dbo.tbl_Release (JobId);
GO

/* ---------------------------------------------------------------------
   6. Allow the Go runtime on components (node and python stay allowed)
      Stops with an error, without changing anything, if a component uses
      a runtime other than node / python / go.
   --------------------------------------------------------------------- */
IF EXISTS (SELECT 1 FROM dbo.tbl_AppComponent WHERE Runtime NOT IN (N'node', N'python', N'go'))
BEGIN
    RAISERROR(N'tbl_AppComponent has a Runtime other than node/python/go - Runtime constraint NOT changed. Send this output to the developer.', 16, 1);
END
ELSE
BEGIN
    DECLARE @ck SYSNAME, @def NVARCHAR(MAX), @sql NVARCHAR(MAX);
    DECLARE ck_cur CURSOR LOCAL FAST_FORWARD FOR
        SELECT cc.name, cc.definition
          FROM sys.check_constraints cc
          JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID(N'dbo.tbl_AppComponent') AND c.name = N'Runtime';
    OPEN ck_cur;
    FETCH NEXT FROM ck_cur INTO @ck, @def;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        IF @def NOT LIKE N'%''go''%'
        BEGIN
            SET @sql = N'ALTER TABLE dbo.tbl_AppComponent DROP CONSTRAINT ' + QUOTENAME(@ck) + N';';
            EXEC sp_executesql @sql;
            PRINT N'Dropped old Runtime constraint ' + @ck;
        END
        FETCH NEXT FROM ck_cur INTO @ck, @def;
    END
    CLOSE ck_cur; DEALLOCATE ck_cur;

    IF NOT EXISTS (
        SELECT 1 FROM sys.check_constraints cc
          JOIN sys.columns c ON c.object_id = cc.parent_object_id AND c.column_id = cc.parent_column_id
         WHERE cc.parent_object_id = OBJECT_ID(N'dbo.tbl_AppComponent') AND c.name = N'Runtime')
    BEGIN
        ALTER TABLE dbo.tbl_AppComponent WITH CHECK
            ADD CONSTRAINT CK_Comp_Runtime CHECK (Runtime IN (N'node', N'python', N'go'));
        PRINT N'Runtime constraint now allows node, python, go';
    END
END
GO

/* ---------------------------------------------------------------------
   7. v3.0 settings (editable in the console: Administration -> Approval settings)
      Enforcement starts OFF on purpose: configure approvers first, check the
      preview, send a test e-mail, then switch it on in the console.
   --------------------------------------------------------------------- */
MERGE dbo.tbl_Setting AS t
USING (VALUES
    (N'V30ApprovalEnforce',    N'0',                         N'1 = production deployments need an approved release request'),
    (N'V30PublicUrl',          N'',                          N'Console address used in e-mail links, e.g. https://deploy.example.org/deployconsole/'),
    (N'V30ApproverDb',         N'ApprovalDirectory',                    N'Database that holds dbo.tbl_DefaultUsers'),
    (N'V30ApproverAppn',       N'Deployment',                N'tbl_DefaultUsers.appn for approvers. Rows with appn = <value>:<AppCode> override the default rows for that app'),
    (N'V30ApproverCategory',   N'',                          N'Optional: only rows with this Catgry'),
    (N'V30ApproverType',       N'',                          N'Optional: only rows with this type'),
    (N'V30ApprovalMode',       N'any',                       N'any = one approver per level is enough, all = every approver of the level'),
    (N'V30AllowSelfApproval',  N'0',                         N'1 = the requester may approve their own request'),
    (N'V30TokenHours',         N'72',                        N'Hours an e-mailed approval link stays valid'),
    (N'V30ApprovalValidHours', N'48',                        N'Hours an approved request can be deployed before it expires'),
    (N'V30MinEvidenceDocs',    N'1',                         N'Minimum evidence documents before a request can be submitted'),
    (N'V30RequiredDocTypes',   N'test-results',              N'Comma list of document types that must be attached before submit'),
    (N'V30MaxDocMB',           N'25',                        N'Maximum size of one evidence document (MB)'),
    (N'V30RequireCommit',      N'0',                         N'1 = a commit hash is mandatory on production requests'),
    (N'V30MailMode',           N'live',                      N'live | redirect (all mail to V30MailTestTo) | off'),
    (N'V30MailTestTo',         N'',                          N'Recipient used in redirect mode and for the test e-mail'),
    (N'V30MailFrom',           N'noreply@example.org',  N'Sender address (the relay accepts noreply@, not no-reply@)'),
    (N'V30SmtpHost',           N'smtp.example.org',   N'SMTP relay (port 25, no login)'),
    (N'V30SmtpPort',           N'25',                        N'SMTP port'),
    (N'V30MailDomains',        N'example.org',          N'Only these recipient domains receive mail')
) AS s (SettingKey, SettingValue, Description)
ON t.SettingKey = s.SettingKey
WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, Description) VALUES (s.SettingKey, s.SettingValue, s.Description);
GO

/* ---------------------------------------------------------------------
   8. Read-only helper: what is in ApprovalDirectory.dbo.tbl_DefaultUsers?
      Run this block on its own to decide V30ApproverAppn / Category / Type.
   --------------------------------------------------------------------- */
/*
SELECT LTRIM(RTRIM(appn)) AS appn, LTRIM(RTRIM(Catgry)) AS Catgry, LTRIM(RTRIM(type)) AS type,
       COUNT(*) AS rows_total, SUM(CASE WHEN isactive = 1 THEN 1 ELSE 0 END) AS rows_active
  FROM ApprovalDirectory.dbo.tbl_DefaultUsers
 GROUP BY LTRIM(RTRIM(appn)), LTRIM(RTRIM(Catgry)), LTRIM(RTRIM(type))
 ORDER BY appn, Catgry, type;
*/

/* ---------------------------------------------------------------------
   9. Permissions - only needed when the console does NOT log in as sa
   --------------------------------------------------------------------- */
/*
USE ApprovalDirectory;
CREATE USER fleet_deploy FOR LOGIN fleet_deploy;   -- skip if it already exists
GRANT SELECT ON dbo.tbl_DefaultUsers TO fleet_deploy;
*/

PRINT N'Deploy Console v3.0 release governance schema ready.';
GO
