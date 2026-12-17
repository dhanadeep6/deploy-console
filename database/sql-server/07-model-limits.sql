IF COL_LENGTH('dbo.ModelKeys','Rpm') IS NULL ALTER TABLE dbo.ModelKeys ADD Rpm INT NOT NULL DEFAULT 0;
IF COL_LENGTH('dbo.ModelKeys','MinuteKey') IS NULL ALTER TABLE dbo.ModelKeys ADD MinuteKey VARCHAR(16) NOT NULL DEFAULT '';
IF COL_LENGTH('dbo.ModelKeys','MinuteCalls') IS NULL ALTER TABLE dbo.ModelKeys ADD MinuteCalls INT NOT NULL DEFAULT 0;
IF COL_LENGTH('dbo.ModelKeys','MonthlyCap') IS NULL ALTER TABLE dbo.ModelKeys ADD MonthlyCap INT NOT NULL DEFAULT 0;
IF COL_LENGTH('dbo.ModelKeys','MonthKey') IS NULL ALTER TABLE dbo.ModelKeys ADD MonthKey VARCHAR(7) NOT NULL DEFAULT '';
IF COL_LENGTH('dbo.ModelKeys','OutputUsed') IS NULL ALTER TABLE dbo.ModelKeys ADD OutputUsed BIGINT NOT NULL DEFAULT 0;
