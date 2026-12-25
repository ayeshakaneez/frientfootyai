-- Run once on this PC. Only the shared reference rows are read from the existing database.
USE [Friend_Footy_DB];
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME() <> N'Friend_Footy_DB' THROW 51000, 'Check the destination database.', 1;
IF EXISTS(SELECT 1 FROM dbo.teams) OR EXISTS(SELECT 1 FROM dbo.players) OR EXISTS(SELECT 1 FROM dbo.team_aliases)
    THROW 51000, 'Roster already exists. No records changed.', 1;
BEGIN TRANSACTION;
SET IDENTITY_INSERT dbo.teams ON;
INSERT INTO dbo.teams (team_id, team_name, primary_color, short_code)
SELECT team_id, team_name, primary_color, short_code FROM Final_footy_DB.dbo.teams;
SET IDENTITY_INSERT dbo.teams OFF;
SET IDENTITY_INSERT dbo.team_aliases ON;
INSERT INTO dbo.team_aliases (alias_id, alias, team_id)
SELECT alias_id, alias, team_id FROM Final_footy_DB.dbo.team_aliases;
SET IDENTITY_INSERT dbo.team_aliases OFF;
SET IDENTITY_INSERT dbo.players ON;
INSERT INTO dbo.players (player_id, name, jersey_no, team_id, position)
SELECT player_id, name, jersey_no, team_id, position FROM Final_footy_DB.dbo.players;
SET IDENTITY_INSERT dbo.players OFF;
COMMIT TRANSACTION;
SELECT DB_NAME() AS db, (SELECT COUNT(*) FROM teams) AS teams,
(SELECT COUNT(*) FROM players) AS players,(SELECT COUNT(*) FROM team_aliases) AS aliases,
(SELECT COUNT(*) FROM users) as users, (SELECT COUNT(*) FROM matches) as matches;
