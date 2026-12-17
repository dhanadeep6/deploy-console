IF OBJECT_ID('dbo.ContainerQueue','U') IS NULL
CREATE TABLE dbo.ContainerQueue (
 Id VARCHAR(36) PRIMARY KEY,AppId VARCHAR(36) NOT NULL REFERENCES ContainerApps(Id),
 Operation VARCHAR(12) NOT NULL,JobState VARCHAR(16) NOT NULL,Submitted VARCHAR(24) NOT NULL
);
IF OBJECT_ID('dbo.HostTeams','U') IS NULL
CREATE TABLE dbo.HostTeams (
 Team VARCHAR(48) NOT NULL,Username VARCHAR(48) NOT NULL,PRIMARY KEY(Team,Username)
);
IF OBJECT_ID('dbo.TeamPermissions','U') IS NULL
CREATE TABLE dbo.TeamPermissions (
 Team VARCHAR(48) NOT NULL,HostId VARCHAR(36) NOT NULL REFERENCES LinuxHosts(Id),
 PermissionName VARCHAR(32) NOT NULL,PRIMARY KEY(Team,HostId,PermissionName)
);
