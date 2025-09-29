CREATE TABLE dbo.users (
  user_id     BIGINT IDENTITY(1,1) PRIMARY KEY,
  username    NVARCHAR(255) NOT NULL UNIQUE,
  created_at  DATETIMEOFFSET NOT NULL DEFAULT SYSUTCDATETIME()
);

CREATE TABLE dbo.tags (
  tag_id  BIGINT IDENTITY(1,1) PRIMARY KEY,
  tag     NVARCHAR(255) NOT NULL UNIQUE
);

CREATE TABLE dbo.user_tags (
  user_id BIGINT NOT NULL
      CONSTRAINT FK_user_tags_users
      REFERENCES dbo.users(user_id) ON DELETE CASCADE,
  tag_id  BIGINT NOT NULL
      CONSTRAINT FK_user_tags_tags
      REFERENCES dbo.tags(tag_id) ON DELETE CASCADE,
  score   DECIMAL(6,2) NOT NULL,
  CONSTRAINT PK_user_tags PRIMARY KEY (user_id, tag_id)
);

CREATE INDEX idx_user_tags_score ON dbo.user_tags(score);

CREATE TABLE dbo.macros (
  user_id    BIGINT PRIMARY KEY
      CONSTRAINT FK_macros_users
      REFERENCES dbo.users(user_id) ON DELETE CASCADE,
  calories   INT NOT NULL CHECK (calories >= 0),
  protein_g  DECIMAL(6,1) NOT NULL CHECK (protein_g >= 0),
  fat_g      DECIMAL(6,1) NOT NULL CHECK (fat_g >= 0),
  carbs_g    DECIMAL(6,1) NOT NULL CHECK (carbs_g >= 0),
  updated_at DATETIMEOFFSET NOT NULL DEFAULT SYSUTCDATETIME()
);
