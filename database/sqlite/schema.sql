CREATE TABLE IF NOT EXISTS tbl_Server (
 ScriptsVersion TEXT NULL ,
 ScriptsSyncedAt TEXT NULL,
 ServerId INTEGER PRIMARY KEY AUTOINCREMENT,
 ServerName TEXT COLLATE NOCASE NOT NULL,
 HostName TEXT COLLATE NOCASE NOT NULL,
 Description TEXT NULL,
 GitRoot TEXT NOT NULL DEFAULT ('D:\git repos'),
 AgentRoot TEXT NOT NULL DEFAULT ('D:\DeployAgent'),
 Pm2Home TEXT NULL,
 PythonExe TEXT NULL,
 Status TEXT NOT NULL DEFAULT ('New'),
 FactsJson TEXT NULL,
 LastBootstrapAt TEXT NULL,
 LastBootstrapJob BIGINT NULL,
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL,
 CONSTRAINT UQ_Server_Name UNIQUE (ServerName),
 CONSTRAINT UQ_Server_Host UNIQUE (HostName)
);

CREATE TABLE IF NOT EXISTS tbl_App (
 RemoteName TEXT NULL ,
 DecommissionedAt TEXT NULL ,
 DecommissionedBy TEXT NULL ,
 DecommissionNote TEXT NULL,
 AppId INTEGER PRIMARY KEY AUTOINCREMENT,
 AppCode TEXT COLLATE NOCASE NOT NULL,
 DisplayName TEXT NOT NULL,
 RepoUrl TEXT NULL,
 RepoFolder TEXT NOT NULL,
 Description TEXT NULL,
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL,
 CONSTRAINT UQ_App_Code UNIQUE (AppCode)
);

CREATE TABLE IF NOT EXISTS tbl_AppComponent (
 LogPaths TEXT NULL,
 ComponentId INTEGER PRIMARY KEY AUTOINCREMENT,
 AppId INT NOT NULL REFERENCES tbl_App(AppId),
 ComponentCode TEXT COLLATE NOCASE NOT NULL,
 Kind TEXT NOT NULL,
 Runtime TEXT NOT NULL,
 HostingMode TEXT NOT NULL,
 SourceSubdir TEXT NOT NULL DEFAULT ('.'),
 BuildCommand TEXT NULL,
 BuildOutputDir TEXT NULL,
 InstallCommand TEXT NULL,
 EntryPoint TEXT NULL,
 StartArgs TEXT NULL,
 HealthPath TEXT NULL DEFAULT ('/'),
 HealthTimeoutSec INT NOT NULL DEFAULT (90),
 ExcludeList TEXT NULL,
 SharedFiles TEXT NULL,
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL,
 CONSTRAINT UQ_Comp UNIQUE (AppId, ComponentCode),
 CONSTRAINT CK_Comp_Kind CHECK (Kind IN ('frontend', 'backend')),
 CONSTRAINT CK_Comp_Runtime CHECK (Runtime IN ('node', 'python', 'go')),
 CONSTRAINT CK_Comp_Hosting CHECK (HostingMode IN ('iis-static', 'service'))
);

CREATE TABLE IF NOT EXISTS tbl_AppEnvironment (
 EnvId INTEGER PRIMARY KEY AUTOINCREMENT,
 AppId INT NOT NULL REFERENCES tbl_App(AppId),
 EnvName TEXT COLLATE NOCASE NOT NULL,
 SourceServerId INT NOT NULL REFERENCES tbl_Server(ServerId),
 TargetServerId INT NOT NULL REFERENCES tbl_Server(ServerId),
 Branch TEXT NOT NULL DEFAULT ('main'),
 IsProduction BIT NOT NULL DEFAULT (0),
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL,
 CONSTRAINT UQ_Env UNIQUE (AppId, EnvName)
);

CREATE TABLE IF NOT EXISTS tbl_ComponentTarget (
 GatewayPort INT NULL ,
 GatewayBind TEXT NULL ,
 Workers INT NULL ,
 UrlPath TEXT NULL ,
 Protocol TEXT NOT NULL
        DEFAULT 'http' ,
 CertFile TEXT NULL ,
 KeyFile TEXT NULL,
 TargetId INTEGER PRIMARY KEY AUTOINCREMENT,
 ComponentId INT NOT NULL REFERENCES tbl_AppComponent(ComponentId),
 EnvId INT NOT NULL REFERENCES tbl_AppEnvironment(EnvId),
 DeployRoot TEXT NOT NULL,
 IisSiteName TEXT NULL,
 SiteBindings TEXT NULL,
 AppPoolName TEXT NULL,
 BluePort INT NULL,
 GreenPort INT NULL,
 ProcessPrefix TEXT NULL,
 SwitchMode TEXT NOT NULL DEFAULT ('gateway'),
 FarmName TEXT NULL,
 WebConfigPath TEXT NULL,
 RuleName TEXT NULL,
 EnvVarsJson TEXT NULL,
 DrainSeconds INT NOT NULL DEFAULT (30),
 ActiveSlot TEXT NULL,
 ActiveReleaseId BIGINT NULL,
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL,
 CONSTRAINT UQ_Tgt UNIQUE (ComponentId, EnvId),
 CONSTRAINT CK_Tgt_Switch CHECK (SwitchMode IN ('gateway', 'arr-farm', 'webconfig-rule', 'none'))
);

CREATE TABLE IF NOT EXISTS tbl_Certificate (
 CertId INTEGER PRIMARY KEY AUTOINCREMENT,
 CertName TEXT NOT NULL,
 FileName TEXT NOT NULL,
 PasswordEnc TEXT NULL,
 Thumbprint TEXT NULL,
 Subject TEXT NULL,
 ExpiresOn TEXT NULL,
 Notes TEXT NULL,
 IsActive BIT NOT NULL DEFAULT (1),
 CreatedBy TEXT NOT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 CONSTRAINT UQ_Cert_Name UNIQUE (CertName)
);

CREATE TABLE IF NOT EXISTS tbl_ServerCertificate (
 Id INTEGER PRIMARY KEY AUTOINCREMENT,
 CertId INT NOT NULL REFERENCES tbl_Certificate(CertId),
 ServerId INT NOT NULL REFERENCES tbl_Server(ServerId),
 BoundSite TEXT NULL,
 BoundHost TEXT NULL,
 BoundPort INT NULL,
 InstalledBy TEXT NOT NULL,
 InstalledAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 JobId BIGINT NULL
);

CREATE TABLE IF NOT EXISTS tbl_Job (
 JobId INTEGER PRIMARY KEY AUTOINCREMENT,
 JobType TEXT NOT NULL,
 Status TEXT NOT NULL DEFAULT ('Queued'),
 AppId INT NULL,
 EnvId INT NULL,
 SourceServerId INT NULL,
 TargetServerId INT NULL,
 Branch TEXT NULL,
 CommitHash TEXT NULL,
 Components TEXT NULL,
 Title TEXT NOT NULL,
 ParamsJson TEXT NULL,
 ResultJson TEXT NULL,
 ErrorMessage TEXT NULL,
 RequestedBy TEXT NOT NULL,
 RequestedName TEXT NULL,
 RequestedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 StartedAt TEXT NULL,
 EndedAt TEXT NULL,
 CancelRequested BIT NOT NULL DEFAULT (0)
);

CREATE TABLE IF NOT EXISTS tbl_JobStep (
 StepId INTEGER PRIMARY KEY AUTOINCREMENT,
 JobId BIGINT NOT NULL REFERENCES tbl_Job(JobId),
 Seq INT NOT NULL,
 StepName TEXT NOT NULL,
 ServerName TEXT COLLATE NOCASE NULL,
 Status TEXT NOT NULL DEFAULT ('Pending'),
 StartedAt TEXT NULL,
 EndedAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_JobLog (
 LogId INTEGER PRIMARY KEY AUTOINCREMENT,
 JobId BIGINT NOT NULL,
 StepId BIGINT NULL,
 LogTime TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 Lvl TEXT NOT NULL DEFAULT ('info'),
 Line TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tbl_Release (
 VersionLabel TEXT NULL ,
 ReleaseRequestId BIGINT NULL,
 ReleaseId INTEGER PRIMARY KEY AUTOINCREMENT,
 TargetId INT NOT NULL REFERENCES tbl_ComponentTarget(TargetId),
 JobId BIGINT NOT NULL,
 Branch TEXT NULL,
 CommitHash TEXT NULL,
 Slot TEXT NOT NULL,
 Port INT NULL,
 Status TEXT NOT NULL,
 DeployedBy TEXT NOT NULL,
 DeployedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE IF NOT EXISTS tbl_AuditLog (
 AuditId INTEGER PRIMARY KEY AUTOINCREMENT,
 AuditTime TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UserId TEXT NULL,
 EmpId TEXT NULL,
 UserName TEXT NULL,
 ClientIp TEXT NULL,
 Action TEXT NOT NULL,
 EntityType TEXT NULL,
 EntityId TEXT NULL,
 AppCode TEXT COLLATE NOCASE NULL,
 Outcome TEXT NOT NULL DEFAULT ('Success'),
 Details TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_Setting (
 SettingKey TEXT NOT NULL PRIMARY KEY,
 SettingValue TEXT NULL,
 Description TEXT NULL,
 UpdatedBy TEXT NULL,
 UpdatedAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS ConsoleAccess (
 APPN TEXT NOT NULL, ROLE TEXT NOT NULL,
 USR TEXT NOT NULL, STS BIT NOT NULL DEFAULT 1,
 PRIMARY KEY (APPN, USR)
);

CREATE TABLE IF NOT EXISTS tbl_ConfigFileVersion (
 VersionId INTEGER PRIMARY KEY AUTOINCREMENT,
 TargetId INT NOT NULL REFERENCES tbl_ComponentTarget(TargetId),
 FileName TEXT NOT NULL,
 ContentEnc TEXT NOT NULL,
 ContentHash TEXT NOT NULL,
 SizeBytes INT NOT NULL,
 Source TEXT NOT NULL,
 Comment TEXT NULL,
 AppliedLive BIT NOT NULL DEFAULT (0),
 JobId BIGINT NULL,
 CreatedBy TEXT NOT NULL,
 CreatedName TEXT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE IF NOT EXISTS tbl_GitRelease (
 GitReleaseId INTEGER PRIMARY KEY AUTOINCREMENT,
 AppId INT NOT NULL REFERENCES tbl_App(AppId),
 ServerId INT NOT NULL REFERENCES tbl_Server(ServerId),
 TagName TEXT NOT NULL,
 CommitHash TEXT NULL,
 Title TEXT NULL,
 Notes TEXT NULL,
 Pushed BIT NOT NULL DEFAULT (0),
 IsDeleted BIT NOT NULL DEFAULT (0),
 JobId BIGINT NULL,
 CreatedBy TEXT NOT NULL,
 CreatedName TEXT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

CREATE TABLE IF NOT EXISTS tbl_ServerStatus (
 ServerId INT NOT NULL PRIMARY KEY REFERENCES tbl_Server(ServerId),
 CollectedAt TEXT NOT NULL,
 Reachable BIT NOT NULL,
 ErrorMessage TEXT NULL,
 StatusJson TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_MonitorEvent (
 EventId INTEGER PRIMARY KEY AUTOINCREMENT,
 EventKey TEXT NOT NULL,
 EventTime TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 Severity TEXT NOT NULL,
 Kind TEXT NOT NULL,
 ServerId INT NULL,
 AppId INT NULL,
 TargetId INT NULL,
 Message TEXT NOT NULL,
 ResolvedAt TEXT NULL,
 AckBy TEXT NULL,
 AckAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_ReleaseRequest (
 RequestId INTEGER PRIMARY KEY AUTOINCREMENT,
 RequestNo TEXT NULL,
 AppId INT NOT NULL REFERENCES tbl_App(AppId),
 EnvId INT NOT NULL REFERENCES tbl_AppEnvironment(EnvId),
 ComponentIds TEXT NOT NULL,
 Components TEXT NOT NULL,
 Branch TEXT NOT NULL,
 CommitHash TEXT NULL,
 VersionLabel TEXT NOT NULL,
 Title TEXT NOT NULL,
 ChangeSummary TEXT NOT NULL,
 TestSummary TEXT NOT NULL,
 RollbackPlan TEXT NULL,
 RiskLevel TEXT NOT NULL DEFAULT ('Low'),
 PlannedAt TEXT NULL,
 SourceServerId INT NULL,
 TargetServerId INT NULL,
 SyncMode TEXT NOT NULL DEFAULT ('pull'),
 SkipBuild BIT NOT NULL DEFAULT (0),
 Status TEXT NOT NULL DEFAULT ('Draft'),

 CurrentLevel INT NULL,
 TotalLevels INT NULL,
 ApprovalMode TEXT NULL,
 RequestedBy TEXT NOT NULL,
 RequestedName TEXT NULL,
 RequestedEmail TEXT NULL,
 RequestedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 UpdatedAt TEXT NULL,
 SubmittedAt TEXT NULL,
 DecidedAt TEXT NULL,
 ApprovedUntil TEXT NULL,
 JobId BIGINT NULL,
 DeployAttempts INT NOT NULL DEFAULT (0),
 DeployedAt TEXT NULL,
 DeployedBy TEXT NULL,
 DeployedCommit TEXT NULL,
 CommitMismatch BIT NOT NULL DEFAULT (0),
 ClosedNote TEXT NULL,
 CONSTRAINT CK_RR_Status CHECK (Status IN ('Draft', 'Pending', 'Approved', 'Rejected', 'Cancelled', 'Expired', 'Deploying', 'Deployed', 'Failed')),
 CONSTRAINT CK_RR_Risk CHECK (RiskLevel IN ('Low', 'Medium', 'High')),
 CONSTRAINT CK_RR_Sync CHECK (SyncMode IN ('pull', 'reset', 'none'))
);

CREATE TABLE IF NOT EXISTS tbl_ReleaseApproval (
 ApprovalId INTEGER PRIMARY KEY AUTOINCREMENT,
 RequestId BIGINT NOT NULL REFERENCES tbl_ReleaseRequest(RequestId),
 ApprovalLevel INT NOT NULL,
 ApproverEmpId TEXT NOT NULL,
 ApproverEmail TEXT NULL,
 ApproverDesg TEXT NULL,
 ApproverDept TEXT NULL,
 Category TEXT NULL,
 SourceRowId INT NULL,
 TokenHash TEXT NULL,
 TokenExpiresAt TEXT NULL,
 NotifiedAt TEXT NULL,
 Decision TEXT NULL,
 DecisionAt TEXT NULL,
 DecisionComment TEXT NULL,
 DecisionVia TEXT NULL,
 DecisionIp TEXT NULL,
 DecidedByName TEXT NULL,
 CONSTRAINT CK_RA_Decision CHECK (Decision IS NULL OR Decision IN ('Approved', 'Rejected', 'Skipped'))
);

CREATE TABLE IF NOT EXISTS tbl_ReleaseDocument (
 DocId INTEGER PRIMARY KEY AUTOINCREMENT,
 RequestId BIGINT NOT NULL REFERENCES tbl_ReleaseRequest(RequestId),
 DocType TEXT NOT NULL,
 Stage TEXT NOT NULL DEFAULT ('pre'),
 OriginalName TEXT NOT NULL,
 StoredPath TEXT NOT NULL,
 SizeBytes BIGINT NOT NULL,
 ContentType TEXT NULL,
 Sha256 TEXT NOT NULL,
 Notes TEXT NULL,
 UploadedBy TEXT NOT NULL,
 UploadedName TEXT NULL,
 UploadedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 IsDeleted BIT NOT NULL DEFAULT (0),
 DeletedBy TEXT NULL,
 DeletedAt TEXT NULL,
 CONSTRAINT CK_RD_Stage CHECK (Stage IN ('pre', 'post'))
);

CREATE TABLE IF NOT EXISTS tbl_ReleaseEvent (
 EventId INTEGER PRIMARY KEY AUTOINCREMENT,
 RequestId BIGINT NOT NULL REFERENCES tbl_ReleaseRequest(RequestId),
 EventTime TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP),
 Actor TEXT NULL,
 ActorName TEXT NULL,
 EventType TEXT NOT NULL,
 Details TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_AppCreator (
 Kind TEXT NOT NULL DEFAULT ('user'),
 CreatorId INTEGER PRIMARY KEY AUTOINCREMENT, EmpId TEXT NOT NULL, DisplayName TEXT NULL,
 Allowance INT NOT NULL DEFAULT (0), Note TEXT NULL,
 GrantedBy TEXT NULL, GrantedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP), UpdatedAt TEXT NULL
);

CREATE TABLE IF NOT EXISTS tbl_AppOwner (
 OwnerKind TEXT NOT NULL DEFAULT ('user'),
 OwnerId INTEGER PRIMARY KEY AUTOINCREMENT, AppId INT NOT NULL, EmpId TEXT NOT NULL,
 ViaAllowance BIT NOT NULL DEFAULT (0), CreatedBy TEXT NULL,
 CreatedAt TEXT NOT NULL DEFAULT (CURRENT_TIMESTAMP)
);

INSERT OR IGNORE INTO tbl_Setting (SettingKey, SettingValue, Description) VALUES
('PsExecPath',        'D:\Applications\fleet-DeployConsole\tools\PsExec64.exe', 'Full path of PsExec64.exe on the console host'),
    ('PsExecTimeoutSec',  '1800',            'Max seconds a single remote script may run'),
    ('DefaultGitRoot',    'D:\git repos',    'Default git root for new servers'),
    ('DefaultAgentRoot',  'D:\DeployAgent',  'Default agent root for new servers'),
    ('KeepPackages',      '5',               'Number of package folders kept per app on source/target'),
    ('LogRetentionDays',  '180',             'Job logs older than this are purged at startup');

INSERT OR IGNORE INTO tbl_Setting (SettingKey, SettingValue, Description) VALUES
('MonitorIntervalMin', '5',  'Minutes between automatic status collection of every Ready server (0 = off)'),
    ('DiskWarnGB',         '10', 'Raise a warning when a drive has less free space (GB)'),
    ('LogTailKB',          '64', 'Default KB read from the end of a log file in the log viewer');

INSERT OR IGNORE INTO tbl_Setting (SettingKey, SettingValue, Description) VALUES
('PortBase', '5030', 'First port the Add-application wizard suggests (gateway / blue / green blocks of 10, staging +100)');

INSERT OR IGNORE INTO tbl_Setting (SettingKey, SettingValue, Description) VALUES
('V30ApprovalEnforce',    '0',                         '1 = production deployments need an approved release request'),
    ('V30PublicUrl',          '',                          'Console address used in e-mail links, e.g. https://deploy.example.org/deployconsole/'),
    ('V30ApproverAppn',       'Deployment',                'ApprovalAssignments.appn for approvers. Rows with appn = <value>:<AppCode> override the default rows for that app'),
    ('V30ApproverCategory',   '',                          'Optional: only rows with this Catgry'),
    ('V30ApproverType',       '',                          'Optional: only rows with this type'),
    ('V30ApprovalMode',       'any',                       'any = one approver per level is enough, all = every approver of the level'),
    ('V30AllowSelfApproval',  '0',                         '1 = the requester may approve their own request'),
    ('V30TokenHours',         '72',                        'Hours an e-mailed approval link stays valid'),
    ('V30ApprovalValidHours', '48',                        'Hours an approved request can be deployed before it expires'),
    ('V30MinEvidenceDocs',    '1',                         'Minimum evidence documents before a request can be submitted'),
    ('V30RequiredDocTypes',   'test-results',              'Comma list of document types that must be attached before submit'),
    ('V30MaxDocMB',           '25',                        'Maximum size of one evidence document (MB)'),
    ('V30RequireCommit',      '0',                         '1 = a commit hash is mandatory on production requests'),
    ('V30MailMode',           'off',                      'live | redirect (all mail to V30MailTestTo) | off'),
    ('V30MailTestTo',         '',                          'Recipient used in redirect mode and for the test e-mail'),
    ('V30MailFrom',           'noreply@example.org',  'Sender address (the relay accepts noreply@, not no-reply@)'),
    ('V30SmtpHost',           'smtp.example.org',   'SMTP relay (port 25, no login)'),
    ('V30SmtpPort',           '25',                        'SMTP port'),
    ('V30MailDomains',        'example.org',          'Only these recipient domains receive mail');

CREATE TABLE IF NOT EXISTS ApprovalAssignments (
 id INTEGER PRIMARY KEY,
 appn TEXT NOT NULL DEFAULT 'Deployment',
 Catgry TEXT, dept TEXT, sno INTEGER NOT NULL DEFAULT 1,
 Desg TEXT, type TEXT, userempid TEXT NOT NULL, email TEXT,
 isactive INTEGER NOT NULL DEFAULT 1,
 UNIQUE(appn,userempid)
);
CREATE UNIQUE INDEX IF NOT EXISTS UX_AppCreator_KindKey ON tbl_AppCreator (Kind, EmpId);
CREATE INDEX IF NOT EXISTS IX_AppOwner_Emp ON tbl_AppOwner (EmpId);
CREATE INDEX IF NOT EXISTS IX_Job_Status ON tbl_Job(Status,JobId);
CREATE INDEX IF NOT EXISTS IX_JobLog_Job ON tbl_JobLog(JobId,LogId);
CREATE INDEX IF NOT EXISTS IX_Audit_App ON tbl_AuditLog(AppCode,AuditId);

CREATE TABLE IF NOT EXISTS LinuxHosts (
 Id TEXT PRIMARY KEY, Host TEXT NOT NULL, Port INTEGER NOT NULL,
 Platform TEXT NOT NULL, Fingerprint TEXT NOT NULL, KeyCipher TEXT NOT NULL,
 UNIQUE(Host,Port)
);

CREATE TABLE IF NOT EXISTS HostedModels (
 Id VARCHAR(36) PRIMARY KEY,HostId VARCHAR(36) NOT NULL REFERENCES LinuxHosts(Id),
 Engine VARCHAR(16) NOT NULL,ModelName VARCHAR(128) NOT NULL,Port INT NOT NULL,UNIQUE(HostId,Port)
);
CREATE TABLE IF NOT EXISTS ModelKeys (
 Id VARCHAR(36) PRIMARY KEY,ModelId VARCHAR(36) NOT NULL REFERENCES HostedModels(Id),
 Label NVARCHAR(80) NOT NULL,TokenHash VARCHAR(64) NOT NULL UNIQUE,DailyLimit INT NOT NULL,
 MaxOutput INT NOT NULL,UsageDay VARCHAR(10) NOT NULL,Calls INT NOT NULL DEFAULT 0,
 Tokens BIGINT NOT NULL DEFAULT 0,Revoked INT NOT NULL DEFAULT 0,Expires VARCHAR(24) NOT NULL
);

CREATE TABLE IF NOT EXISTS ContainerApps (
 Id VARCHAR(36) PRIMARY KEY,HostId VARCHAR(36) NOT NULL REFERENCES LinuxHosts(Id),
 AppName VARCHAR(60) NOT NULL,Domain VARCHAR(253) UNIQUE NOT NULL,
 ConfigCipher NVARCHAR(4000) NOT NULL,CurrentSlot VARCHAR(8),LastStatus VARCHAR(32) NOT NULL
);

CREATE TABLE IF NOT EXISTS CloudInventory (
 ResourceId VARCHAR(512) PRIMARY KEY,Provider VARCHAR(16) NOT NULL,DisplayName NVARCHAR(200) NOT NULL,
 Region VARCHAR(64) NOT NULL,Address VARCHAR(64),MachineType VARCHAR(128)
);

CREATE TABLE IF NOT EXISTS PlatformGrants (
 Username VARCHAR(48) NOT NULL,
 PermissionName VARCHAR(32) NOT NULL,
 PRIMARY KEY (Username,PermissionName)
);

CREATE TABLE IF NOT EXISTS ContainerQueue (
 Id VARCHAR(36) PRIMARY KEY,AppId VARCHAR(36) NOT NULL REFERENCES ContainerApps(Id),
 Operation VARCHAR(12) NOT NULL,JobState VARCHAR(16) NOT NULL,Submitted VARCHAR(24) NOT NULL
);

CREATE TABLE IF NOT EXISTS HostTeams (
 Team VARCHAR(48) NOT NULL,Username VARCHAR(48) NOT NULL,PRIMARY KEY(Team,Username)
);

CREATE TABLE IF NOT EXISTS TeamPermissions (
 Team VARCHAR(48) NOT NULL,HostId VARCHAR(36) NOT NULL REFERENCES LinuxHosts(Id),
 PermissionName VARCHAR(32) NOT NULL,PRIMARY KEY(Team,HostId,PermissionName)
);
