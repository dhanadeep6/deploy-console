/* =====================================================================
   Deploy Console - consolidated database script
   Server   : console-host\sqlexpress
   Database : DeployConsole   (new database - all console data)
   Access   : read from DeployConsole.dbo.ConsoleAccess (created below)
   Re-runnable: every object is created only if it does not exist.
   ===================================================================== */
USE master;
GO
IF DB_ID(N'DeployConsole') IS NULL
BEGIN
    CREATE DATABASE DeployConsole;
END
GO
USE DeployConsole;
GO

/* ---------------------------------------------------------------------
   1. Servers - every machine the console can build on / deploy to
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_Server', N'U') IS NULL
CREATE TABLE dbo.tbl_Server (
    ServerId          INT IDENTITY(1,1) PRIMARY KEY,
    ServerName        NVARCHAR(100)  NOT NULL,           -- display name e.g. console-host, web-host, build-host
    HostName          NVARCHAR(255)  NOT NULL,           -- NetBIOS/DNS name used by PsExec and UNC
    Description       NVARCHAR(500)  NULL,
    GitRoot           NVARCHAR(400)  NOT NULL CONSTRAINT DF_Server_GitRoot   DEFAULT (N'D:\git repos'),
    AgentRoot         NVARCHAR(400)  NOT NULL CONSTRAINT DF_Server_AgentRoot DEFAULT (N'D:\DeployAgent'),
    Pm2Home           NVARCHAR(400)  NULL,               -- optional fixed PM2_HOME on that server
    PythonExe         NVARCHAR(400)  NULL,               -- optional full path; default = python on PATH
    Status            NVARCHAR(20)   NOT NULL CONSTRAINT DF_Server_Status DEFAULT (N'New'), -- New | Ready | Failed | Disabled
    FactsJson         NVARCHAR(MAX)  NULL,               -- tool versions / IIS / ARR facts from last bootstrap
    LastBootstrapAt   DATETIME2(0)   NULL,
    LastBootstrapJob  BIGINT         NULL,
    IsActive          BIT            NOT NULL CONSTRAINT DF_Server_IsActive DEFAULT (1),
    CreatedBy         NVARCHAR(50)   NOT NULL,
    CreatedAt         DATETIME2(0)   NOT NULL CONSTRAINT DF_Server_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy         NVARCHAR(50)   NULL,
    UpdatedAt         DATETIME2(0)   NULL,
    CONSTRAINT UQ_Server_Name UNIQUE (ServerName),
    CONSTRAINT UQ_Server_Host UNIQUE (HostName)
);
GO

/* ---------------------------------------------------------------------
   2. Applications - AppCode is what goes into ConsoleAccess.APPN
      (Deployment:<AppCode>)
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_App', N'U') IS NULL
CREATE TABLE dbo.tbl_App (
    AppId        INT IDENTITY(1,1) PRIMARY KEY,
    AppCode      NVARCHAR(60)   NOT NULL,                -- e.g. sample, portal, demo
    DisplayName  NVARCHAR(150)  NOT NULL,
    RepoUrl      NVARCHAR(500)  NULL,                    -- git remote (clone if folder missing)
    RepoFolder   NVARCHAR(200)  NOT NULL,                -- folder under server GitRoot
    Description  NVARCHAR(1000) NULL,
    IsActive     BIT            NOT NULL CONSTRAINT DF_App_IsActive DEFAULT (1),
    CreatedBy    NVARCHAR(50)   NOT NULL,
    CreatedAt    DATETIME2(0)   NOT NULL CONSTRAINT DF_App_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy    NVARCHAR(50)   NULL,
    UpdatedAt    DATETIME2(0)   NULL,
    CONSTRAINT UQ_App_Code UNIQUE (AppCode)
);
GO

/* ---------------------------------------------------------------------
   3. Components - frontend / backend of an app, Node or Python
      HostingMode: iis-static (built files served by IIS, slot swap)
                   service    (long-running process under PM2, port swap)
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_AppComponent', N'U') IS NULL
CREATE TABLE dbo.tbl_AppComponent (
    ComponentId     INT IDENTITY(1,1) PRIMARY KEY,
    AppId           INT            NOT NULL REFERENCES dbo.tbl_App(AppId),
    ComponentCode   NVARCHAR(60)   NOT NULL,             -- frontend | backend | api | worker ...
    Kind            NVARCHAR(20)   NOT NULL,             -- frontend | backend
    Runtime         NVARCHAR(20)   NOT NULL,             -- node | python
    HostingMode     NVARCHAR(20)   NOT NULL,             -- iis-static | service
    SourceSubdir    NVARCHAR(300)  NOT NULL CONSTRAINT DF_Comp_Subdir DEFAULT (N'.'), -- folder inside repo
    BuildCommand    NVARCHAR(1000) NULL,                 -- run on SOURCE server, e.g. npm ci && npm run build
    BuildOutputDir  NVARCHAR(300)  NULL,                 -- iis-static: dist | build ; service: blank = whole subdir
    InstallCommand  NVARCHAR(1000) NULL,                 -- run on TARGET in new slot, e.g. npm ci --omit=dev
    EntryPoint      NVARCHAR(300)  NULL,                 -- node: server.js | python: app.py or -m
    StartArgs       NVARCHAR(1000) NULL,                 -- {port} placeholder supported
    HealthPath      NVARCHAR(300)  NULL CONSTRAINT DF_Comp_Health DEFAULT (N'/'),
    HealthTimeoutSec INT           NOT NULL CONSTRAINT DF_Comp_HealthT DEFAULT (90),
    ExcludeList     NVARCHAR(1000) NULL,                 -- ; separated folders/files not packaged
    SharedFiles     NVARCHAR(1000) NULL,                 -- ; separated files kept across releases (.env;web.config)
    IsActive        BIT            NOT NULL CONSTRAINT DF_Comp_IsActive DEFAULT (1),
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Comp_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy       NVARCHAR(50)   NULL,
    UpdatedAt       DATETIME2(0)   NULL,
    CONSTRAINT UQ_Comp UNIQUE (AppId, ComponentCode),
    CONSTRAINT CK_Comp_Kind    CHECK (Kind IN (N'frontend', N'backend')),
    CONSTRAINT CK_Comp_Runtime CHECK (Runtime IN (N'node', N'python')),
    CONSTRAINT CK_Comp_Hosting CHECK (HostingMode IN (N'iis-static', N'service'))
);
GO

/* ---------------------------------------------------------------------
   4. Environments - staging / production / any name
      Source server = where code is pulled & built
      Target server = where it is deployed
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_AppEnvironment', N'U') IS NULL
CREATE TABLE dbo.tbl_AppEnvironment (
    EnvId           INT IDENTITY(1,1) PRIMARY KEY,
    AppId           INT            NOT NULL REFERENCES dbo.tbl_App(AppId),
    EnvName         NVARCHAR(40)   NOT NULL,             -- staging | production | ...
    SourceServerId  INT            NOT NULL REFERENCES dbo.tbl_Server(ServerId),
    TargetServerId  INT            NOT NULL REFERENCES dbo.tbl_Server(ServerId),
    Branch          NVARCHAR(150)  NOT NULL CONSTRAINT DF_Env_Branch DEFAULT (N'main'),
    IsProduction    BIT            NOT NULL CONSTRAINT DF_Env_IsProd DEFAULT (0),
    IsActive        BIT            NOT NULL CONSTRAINT DF_Env_IsActive DEFAULT (1),
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Env_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy       NVARCHAR(50)   NULL,
    UpdatedAt       DATETIME2(0)   NULL,
    CONSTRAINT UQ_Env UNIQUE (AppId, EnvName)
);
GO

/* ---------------------------------------------------------------------
   5. Component targets - per component per environment deploy details
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_ComponentTarget', N'U') IS NULL
CREATE TABLE dbo.tbl_ComponentTarget (
    TargetId        INT IDENTITY(1,1) PRIMARY KEY,
    ComponentId     INT            NOT NULL REFERENCES dbo.tbl_AppComponent(ComponentId),
    EnvId           INT            NOT NULL REFERENCES dbo.tbl_AppEnvironment(EnvId),
    DeployRoot      NVARCHAR(400)  NOT NULL,             -- e.g. D:\Sites\sample-frontend (blue\ green\ shared\ inside)
    IisSiteName     NVARCHAR(200)  NULL,                 -- iis-static: site whose physical path is swapped
    SiteBindings    NVARCHAR(500)  NULL,                 -- used only to create site if missing: http/*:8080:
    AppPoolName     NVARCHAR(200)  NULL,
    BluePort        INT            NULL,                 -- service only
    GreenPort       INT            NULL,                 -- service only
    ProcessPrefix   NVARCHAR(150)  NULL,                 -- PM2 name prefix -> <prefix>-blue / <prefix>-green
    SwitchMode      NVARCHAR(30)   NOT NULL CONSTRAINT DF_Tgt_Switch DEFAULT (N'arr-farm'), -- arr-farm | webconfig-rule | none
    FarmName        NVARCHAR(200)  NULL,                 -- arr-farm mode
    WebConfigPath   NVARCHAR(400)  NULL,                 -- webconfig-rule mode: full path to web.config
    RuleName        NVARCHAR(200)  NULL,                 -- webconfig-rule mode: rewrite rule name
    EnvVarsJson     NVARCHAR(MAX)  NULL,                 -- {"NODE_ENV":"production"} injected into process
    DrainSeconds    INT            NOT NULL CONSTRAINT DF_Tgt_Drain DEFAULT (30), -- old slot stopped after; -1 keep running
    ActiveSlot      NVARCHAR(10)   NULL,                 -- blue | green (mirror of server state.json)
    ActiveReleaseId BIGINT         NULL,
    IsActive        BIT            NOT NULL CONSTRAINT DF_Tgt_IsActive DEFAULT (1),
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Tgt_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy       NVARCHAR(50)   NULL,
    UpdatedAt       DATETIME2(0)   NULL,
    CONSTRAINT UQ_Tgt UNIQUE (ComponentId, EnvId),
    CONSTRAINT CK_Tgt_Switch CHECK (SwitchMode IN (N'arr-farm', N'webconfig-rule', N'none'))
);
GO

/* ---------------------------------------------------------------------
   6. Certificates - PFX stored on console host, password encrypted
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_Certificate', N'U') IS NULL
CREATE TABLE dbo.tbl_Certificate (
    CertId          INT IDENTITY(1,1) PRIMARY KEY,
    CertName        NVARCHAR(150)  NOT NULL,
    FileName        NVARCHAR(260)  NOT NULL,             -- stored under <console>\certs\
    PasswordEnc     NVARCHAR(1000) NULL,                 -- AES-256-GCM, key = APP_SECRET_KEY
    Thumbprint      NVARCHAR(80)   NULL,
    Subject         NVARCHAR(500)  NULL,
    ExpiresOn       DATETIME2(0)   NULL,
    Notes           NVARCHAR(500)  NULL,
    IsActive        BIT            NOT NULL CONSTRAINT DF_Cert_IsActive DEFAULT (1),
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Cert_CreatedAt DEFAULT (SYSDATETIME()),
    CONSTRAINT UQ_Cert_Name UNIQUE (CertName)
);
GO

IF OBJECT_ID(N'dbo.tbl_ServerCertificate', N'U') IS NULL
CREATE TABLE dbo.tbl_ServerCertificate (
    Id              INT IDENTITY(1,1) PRIMARY KEY,
    CertId          INT            NOT NULL REFERENCES dbo.tbl_Certificate(CertId),
    ServerId        INT            NOT NULL REFERENCES dbo.tbl_Server(ServerId),
    BoundSite       NVARCHAR(200)  NULL,
    BoundHost       NVARCHAR(255)  NULL,
    BoundPort       INT            NULL,
    InstalledBy     NVARCHAR(50)   NOT NULL,
    InstalledAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_SrvCert_At DEFAULT (SYSDATETIME()),
    JobId           BIGINT         NULL
);
GO

/* ---------------------------------------------------------------------
   7. Jobs, steps, logs
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_Job', N'U') IS NULL
CREATE TABLE dbo.tbl_Job (
    JobId           BIGINT IDENTITY(1,1) PRIMARY KEY,
    JobType         NVARCHAR(30)   NOT NULL,             -- BOOTSTRAP | DEPLOY | ROLLBACK | MOVE | CERT_INSTALL
    Status          NVARCHAR(20)   NOT NULL CONSTRAINT DF_Job_Status DEFAULT (N'Queued'), -- Queued | Running | Succeeded | Failed | Cancelled | Interrupted
    AppId           INT            NULL,
    EnvId           INT            NULL,
    SourceServerId  INT            NULL,
    TargetServerId  INT            NULL,
    Branch          NVARCHAR(150)  NULL,
    CommitHash      NVARCHAR(64)   NULL,
    Components      NVARCHAR(500)  NULL,                 -- comma list of component codes
    Title           NVARCHAR(300)  NOT NULL,
    ParamsJson      NVARCHAR(MAX)  NULL,
    ResultJson      NVARCHAR(MAX)  NULL,
    ErrorMessage    NVARCHAR(2000) NULL,
    RequestedBy     NVARCHAR(50)   NOT NULL,
    RequestedName   NVARCHAR(150)  NULL,
    RequestedAt     DATETIME2(0)   NOT NULL CONSTRAINT DF_Job_ReqAt DEFAULT (SYSDATETIME()),
    StartedAt       DATETIME2(0)   NULL,
    EndedAt         DATETIME2(0)   NULL,
    CancelRequested BIT            NOT NULL CONSTRAINT DF_Job_Cancel DEFAULT (0)
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Job_Status')
    CREATE INDEX IX_Job_Status ON dbo.tbl_Job (Status, RequestedAt DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Job_App')
    CREATE INDEX IX_Job_App ON dbo.tbl_Job (AppId, RequestedAt DESC);
GO

IF OBJECT_ID(N'dbo.tbl_JobStep', N'U') IS NULL
CREATE TABLE dbo.tbl_JobStep (
    StepId          BIGINT IDENTITY(1,1) PRIMARY KEY,
    JobId           BIGINT         NOT NULL REFERENCES dbo.tbl_Job(JobId),
    Seq             INT            NOT NULL,
    StepName        NVARCHAR(200)  NOT NULL,
    ServerName      NVARCHAR(100)  NULL,
    Status          NVARCHAR(20)   NOT NULL CONSTRAINT DF_Step_Status DEFAULT (N'Pending'), -- Pending | Running | Succeeded | Failed | Skipped
    StartedAt       DATETIME2(0)   NULL,
    EndedAt         DATETIME2(0)   NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Step_Job')
    CREATE INDEX IX_Step_Job ON dbo.tbl_JobStep (JobId, Seq);
GO

IF OBJECT_ID(N'dbo.tbl_JobLog', N'U') IS NULL
CREATE TABLE dbo.tbl_JobLog (
    LogId           BIGINT IDENTITY(1,1) PRIMARY KEY,
    JobId           BIGINT         NOT NULL,
    StepId          BIGINT         NULL,
    LogTime         DATETIME2(3)   NOT NULL CONSTRAINT DF_Log_Time DEFAULT (SYSDATETIME()),
    Lvl             NVARCHAR(10)   NOT NULL CONSTRAINT DF_Log_Lvl DEFAULT (N'info'), -- info | warn | error | cmd
    Line            NVARCHAR(4000) NOT NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Log_Job')
    CREATE INDEX IX_Log_Job ON dbo.tbl_JobLog (JobId, LogId);
GO

/* ---------------------------------------------------------------------
   8. Releases - deployment history per component target (rollback source)
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_Release', N'U') IS NULL
CREATE TABLE dbo.tbl_Release (
    ReleaseId       BIGINT IDENTITY(1,1) PRIMARY KEY,
    TargetId        INT            NOT NULL REFERENCES dbo.tbl_ComponentTarget(TargetId),
    JobId           BIGINT         NOT NULL,
    Branch          NVARCHAR(150)  NULL,
    CommitHash      NVARCHAR(64)   NULL,
    Slot            NVARCHAR(10)   NOT NULL,
    Port            INT            NULL,
    Status          NVARCHAR(20)   NOT NULL,             -- Active | Previous | Failed | RolledBack
    DeployedBy      NVARCHAR(50)   NOT NULL,
    DeployedAt      DATETIME2(0)   NOT NULL CONSTRAINT DF_Rel_At DEFAULT (SYSDATETIME())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Rel_Target')
    CREATE INDEX IX_Rel_Target ON dbo.tbl_Release (TargetId, ReleaseId DESC);
GO

/* ---------------------------------------------------------------------
   9. Audit log - every user action
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_AuditLog', N'U') IS NULL
CREATE TABLE dbo.tbl_AuditLog (
    AuditId         BIGINT IDENTITY(1,1) PRIMARY KEY,
    AuditTime       DATETIME2(3)   NOT NULL CONSTRAINT DF_Audit_Time DEFAULT (SYSDATETIME()),
    UserId          NVARCHAR(50)   NULL,                 -- local login
    EmpId           NVARCHAR(20)   NULL,
    UserName        NVARCHAR(150)  NULL,
    ClientIp        NVARCHAR(64)   NULL,
    Action          NVARCHAR(60)   NOT NULL,             -- LOGIN, LOGIN_FAILED, SERVER_CREATE, DEPLOY_START ...
    EntityType      NVARCHAR(40)   NULL,
    EntityId        NVARCHAR(60)   NULL,
    AppCode         NVARCHAR(60)   NULL,
    Outcome         NVARCHAR(20)   NOT NULL CONSTRAINT DF_Audit_Outcome DEFAULT (N'Success'),
    Details         NVARCHAR(MAX)  NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Audit_Time')
    CREATE INDEX IX_Audit_Time ON dbo.tbl_AuditLog (AuditTime DESC);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Audit_User')
    CREATE INDEX IX_Audit_User ON dbo.tbl_AuditLog (EmpId, AuditTime DESC);
GO

/* ---------------------------------------------------------------------
   10. Settings - editable from the UI by global admins
   --------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.tbl_Setting', N'U') IS NULL
CREATE TABLE dbo.tbl_Setting (
    SettingKey      NVARCHAR(100)  NOT NULL PRIMARY KEY,
    SettingValue    NVARCHAR(1000) NULL,
    Description     NVARCHAR(500)  NULL,
    UpdatedBy       NVARCHAR(50)   NULL,
    UpdatedAt       DATETIME2(0)   NULL
);
GO

MERGE dbo.tbl_Setting AS t
USING (VALUES
    (N'PsExecPath',        N'D:\Applications\fleet-DeployConsole\tools\PsExec64.exe', N'Full path of PsExec64.exe on the console host'),
    (N'PsExecTimeoutSec',  N'1800',            N'Max seconds a single remote script may run'),
    (N'DefaultGitRoot',    N'D:\git repos',    N'Default git root for new servers'),
    (N'DefaultAgentRoot',  N'D:\DeployAgent',  N'Default agent root for new servers'),
    (N'KeepPackages',      N'5',               N'Number of package folders kept per app on source/target'),
    (N'LogRetentionDays',  N'180',             N'Job logs older than this are purged at startup')
) AS s (SettingKey, SettingValue, Description)
ON t.SettingKey = s.SettingKey
WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, Description) VALUES (s.SettingKey, s.SettingValue, s.Description);
GO

/* ---------------------------------------------------------------------
   11. Access rows (DeployConsole.dbo.ConsoleAccess) - examples, run as needed
       Deployment:all      + Admin -> global admin (servers, certs, all apps)
       Deployment:all      + User  -> read-only on every app
       Deployment:<AppCode>+ Admin -> full control of that one app
       Deployment:<AppCode>+ User  -> read-only on that one app
       Only STS = 1 rows count.
   --------------------------------------------------------------------- */
IF OBJECT_ID('dbo.ConsoleAccess','U') IS NULL
    CREATE TABLE dbo.ConsoleAccess (
        APPN NVARCHAR(100) NOT NULL, ROLE NVARCHAR(16) NOT NULL,
        USR NVARCHAR(50) NOT NULL, STS BIT NOT NULL DEFAULT 1,
        PRIMARY KEY (APPN, USR)
    );
GO

/* ---------------------------------------------------------------------
   12. Login for the console (optional - use instead of sa)
   --------------------------------------------------------------------- */
/*
USE master;
CREATE LOGIN fleet_deploy WITH PASSWORD = N'<strong password>', CHECK_POLICY = ON;
USE DeployConsole;
CREATE USER fleet_deploy FOR LOGIN fleet_deploy;
ALTER ROLE db_datareader ADD MEMBER fleet_deploy;
ALTER ROLE db_datawriter ADD MEMBER fleet_deploy;
USE DeployConsole;
CREATE USER fleet_deploy FOR LOGIN fleet_deploy;
GRANT SELECT ON dbo.ConsoleAccess TO fleet_deploy;
*/

/* =====================================================================
   v2.1 additions - git releases, config (.env) versions, monitoring
   ===================================================================== */

/* 13. Extra component column: custom log files (relative to release folder or absolute) */
IF COL_LENGTH(N'dbo.tbl_AppComponent', N'LogPaths') IS NULL
    ALTER TABLE dbo.tbl_AppComponent ADD LogPaths NVARCHAR(1000) NULL;
GO

/* 14. Config file versions - every saved / restored / detected version of .env, web.config ... */
IF OBJECT_ID(N'dbo.tbl_ConfigFileVersion', N'U') IS NULL
CREATE TABLE dbo.tbl_ConfigFileVersion (
    VersionId       BIGINT IDENTITY(1,1) PRIMARY KEY,
    TargetId        INT            NOT NULL REFERENCES dbo.tbl_ComponentTarget(TargetId),
    FileName        NVARCHAR(200)  NOT NULL,
    ContentEnc      NVARCHAR(MAX)  NOT NULL,             -- AES-256-GCM (APP_SECRET_KEY) - files hold secrets
    ContentHash     NVARCHAR(64)   NOT NULL,             -- sha256 of plain content
    SizeBytes       INT            NOT NULL,
    Source          NVARCHAR(20)   NOT NULL,             -- console | server (found changed on disk) | restore
    Comment         NVARCHAR(500)  NULL,
    AppliedLive     BIT            NOT NULL CONSTRAINT DF_Cfg_Applied DEFAULT (0),
    JobId           BIGINT         NULL,
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedName     NVARCHAR(150)  NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_Cfg_At DEFAULT (SYSDATETIME())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Cfg_Target')
    CREATE INDEX IX_Cfg_Target ON dbo.tbl_ConfigFileVersion (TargetId, FileName, VersionId DESC);
GO

/* 15. Git releases (annotated tags created from the console) */
IF OBJECT_ID(N'dbo.tbl_GitRelease', N'U') IS NULL
CREATE TABLE dbo.tbl_GitRelease (
    GitReleaseId    INT IDENTITY(1,1) PRIMARY KEY,
    AppId           INT            NOT NULL REFERENCES dbo.tbl_App(AppId),
    ServerId        INT            NOT NULL REFERENCES dbo.tbl_Server(ServerId),
    TagName         NVARCHAR(150)  NOT NULL,
    CommitHash      NVARCHAR(64)   NULL,
    Title           NVARCHAR(200)  NULL,
    Notes           NVARCHAR(MAX)  NULL,
    Pushed          BIT            NOT NULL CONSTRAINT DF_GRel_Pushed DEFAULT (0),
    IsDeleted       BIT            NOT NULL CONSTRAINT DF_GRel_Del DEFAULT (0),
    JobId           BIGINT         NULL,
    CreatedBy       NVARCHAR(50)   NOT NULL,
    CreatedName     NVARCHAR(150)  NULL,
    CreatedAt       DATETIME2(0)   NOT NULL CONSTRAINT DF_GRel_At DEFAULT (SYSDATETIME())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_GRel_App')
    CREATE INDEX IX_GRel_App ON dbo.tbl_GitRelease (AppId, GitReleaseId DESC);
GO

/* 16. Monitoring - latest snapshot per server + events (alerts) */
IF OBJECT_ID(N'dbo.tbl_ServerStatus', N'U') IS NULL
CREATE TABLE dbo.tbl_ServerStatus (
    ServerId        INT            NOT NULL PRIMARY KEY REFERENCES dbo.tbl_Server(ServerId),
    CollectedAt     DATETIME2(0)   NOT NULL,
    Reachable       BIT            NOT NULL,
    ErrorMessage    NVARCHAR(2000) NULL,
    StatusJson      NVARCHAR(MAX)  NULL                  -- pm2, IIS sites, app pools, ARR farms, rules, disks, health
);
GO

IF OBJECT_ID(N'dbo.tbl_MonitorEvent', N'U') IS NULL
CREATE TABLE dbo.tbl_MonitorEvent (
    EventId         BIGINT IDENTITY(1,1) PRIMARY KEY,
    EventKey        NVARCHAR(300)  NOT NULL,             -- de-duplication key, e.g. health:target:12
    EventTime       DATETIME2(0)   NOT NULL CONSTRAINT DF_Evt_Time DEFAULT (SYSDATETIME()),
    Severity        NVARCHAR(10)   NOT NULL,             -- info | warn | critical
    Kind            NVARCHAR(40)   NOT NULL,
    ServerId        INT            NULL,
    AppId           INT            NULL,
    TargetId        INT            NULL,
    Message         NVARCHAR(1000) NOT NULL,
    ResolvedAt      DATETIME2(0)   NULL,
    AckBy           NVARCHAR(50)   NULL,
    AckAt           DATETIME2(0)   NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Evt_Open')
    CREATE INDEX IX_Evt_Open ON dbo.tbl_MonitorEvent (EventKey, ResolvedAt);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Evt_Time')
    CREATE INDEX IX_Evt_Time ON dbo.tbl_MonitorEvent (EventTime DESC);
GO

MERGE dbo.tbl_Setting AS t
USING (VALUES
    (N'MonitorIntervalMin', N'5',  N'Minutes between automatic status collection of every Ready server (0 = off)'),
    (N'DiskWarnGB',         N'10', N'Raise a warning when a drive has less free space (GB)'),
    (N'LogTailKB',          N'64', N'Default KB read from the end of a log file in the log viewer')
) AS s (SettingKey, SettingValue, Description)
ON t.SettingKey = s.SettingKey
WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, Description) VALUES (s.SettingKey, s.SettingValue, s.Description);
GO

PRINT 'DeployConsole schema ready.';
GO
