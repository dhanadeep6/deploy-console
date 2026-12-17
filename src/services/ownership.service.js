/**
 * Deploy Console v2.11 - ownership of applications created through an allowance.
 *
 * resolveAccess() (access.service.js) calls applyOwnership() so that EVERY route, every router and every
 * requireAuth run sees the same rights:
 *   - owner kind "user":    that user becomes Admin of the application they created
 *   - owner kind "project": every user who is Admin of that project code (a Deployment:<code> Admin row)
 *                           becomes Admin of the application the project created
 * Project membership is decided by the access-table rows only (never by ownership), so rights never chain.
 *
 * This file imports only db.js, so access.service.js can use it without an import cycle.
 */
import { db } from "../database/connection.js";

export const normEmp = (v) => String(v ?? "").trim().toLowerCase();

let schemaPromise = null;
/** creates / upgrades the tables used for application creators and owners (safe to run any number of times) */
export function ensureOwnerSchema() {
  if (db.sqlite) return Promise.resolve()
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await db.query(
        `IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedAt') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedAt DATETIME2(0) NULL;
         IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionedBy') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionedBy NVARCHAR(50) NULL;
         IF COL_LENGTH(N'dbo.tbl_App', N'DecommissionNote') IS NULL ALTER TABLE dbo.tbl_App ADD DecommissionNote NVARCHAR(500) NULL;`);
      await db.query(
        `IF OBJECT_ID(N'dbo.tbl_AppCreator', N'U') IS NULL
           CREATE TABLE dbo.tbl_AppCreator (
             CreatorId INT IDENTITY(1,1) PRIMARY KEY, EmpId NVARCHAR(50) NOT NULL, DisplayName NVARCHAR(150) NULL,
             Allowance INT NOT NULL CONSTRAINT DF_AppCreator_Allow DEFAULT (0), Note NVARCHAR(300) NULL,
             GrantedBy NVARCHAR(50) NULL, GrantedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AppCreator_At DEFAULT (SYSDATETIME()), UpdatedAt DATETIME2(0) NULL);
         IF COL_LENGTH(N'dbo.tbl_AppCreator', N'Kind') IS NULL ALTER TABLE dbo.tbl_AppCreator ADD Kind NVARCHAR(10) NOT NULL CONSTRAINT DF_AppCreator_Kind DEFAULT (N'user');
         IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_AppCreator_Emp' AND object_id = OBJECT_ID(N'dbo.tbl_AppCreator')) DROP INDEX UX_AppCreator_Emp ON dbo.tbl_AppCreator;
         IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'UX_AppCreator_KindKey' AND object_id = OBJECT_ID(N'dbo.tbl_AppCreator'))
           EXEC(N'CREATE UNIQUE INDEX UX_AppCreator_KindKey ON dbo.tbl_AppCreator (Kind, EmpId)');
         IF OBJECT_ID(N'dbo.tbl_AppOwner', N'U') IS NULL
           CREATE TABLE dbo.tbl_AppOwner (
             OwnerId INT IDENTITY(1,1) PRIMARY KEY, AppId INT NOT NULL, EmpId NVARCHAR(50) NOT NULL,
             ViaAllowance BIT NOT NULL CONSTRAINT DF_AppOwner_Via DEFAULT (0), CreatedBy NVARCHAR(50) NULL,
             CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_AppOwner_At DEFAULT (SYSDATETIME()));
         IF COL_LENGTH(N'dbo.tbl_AppOwner', N'OwnerKind') IS NULL ALTER TABLE dbo.tbl_AppOwner ADD OwnerKind NVARCHAR(10) NOT NULL CONSTRAINT DF_AppOwner_Kind DEFAULT (N'user');
         IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AppOwner_Emp' AND object_id = OBJECT_ID(N'dbo.tbl_AppOwner')) CREATE INDEX IX_AppOwner_Emp ON dbo.tbl_AppOwner (EmpId);`);
    })().catch((e) => { schemaPromise = null; throw new Error(`Database upgrade needed for application creators (${e.message})`); });
  }
  return schemaPromise;
}

let failedAt = 0;
/** adds the applications this user owns (directly, or through a project) to access.apps as Admin. Never throws. */
export async function applyOwnership(access, empid) {
  access.rowApps = { ...access.apps };                 // what the access table itself says (used for project membership)
  if (Date.now() - failedAt < 5 * 60 * 1000) return;   // the tables are not usable: try again in 5 minutes, do not slow every request
  try {
    await ensureOwnerSchema();
    const rows = await db.rows(
      `SELECT a.AppCode, o.OwnerKind, o.EmpId
         FROM dbo.tbl_AppOwner o JOIN dbo.tbl_App a ON a.AppId = o.AppId
        WHERE a.DecommissionedAt IS NULL`);
    if (!rows.length) return;
    const projects = Object.entries(access.rowApps).filter(([, role]) => role === "Admin").map(([code]) => code);
    const me = normEmp(empid);
    for (const o of rows) {
      const mine = (o.OwnerKind || "user") === "project" ? projects.includes(String(o.EmpId).toLowerCase()) : normEmp(o.EmpId) === me;
      if (mine) access.apps[String(o.AppCode).toLowerCase()] = "Admin";
    }
  } catch (e) {
    failedAt = Date.now();
    console.warn("Application ownership not applied:", e.message);
  }
}
