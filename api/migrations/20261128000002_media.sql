-- Uploaded media: one row per stored file.
--
-- Files live on disk (a volume in production) under a server-chosen,
-- unguessable name, and are served as /media/<file_name> (and under v1's
-- /uploads/<file_name>, so existing links keep working).

CREATE TABLE app.media (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_name     text NOT NULL UNIQUE CHECK (file_name ~ '^[a-f0-9]{16}\.(webp|webm|mp4)$'),
    kind          text NOT NULL CHECK (kind IN ('image', 'video')),
    bytes         bigint NOT NULL CHECK (bytes > 0),
    -- Pixel size, known for images only.
    width         integer CHECK (width > 0),
    height        integer CHECK (height > 0),
    -- Name of the file as it was uploaded, for the media library only.
    original_name text,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX media_created_at_idx ON app.media (created_at DESC);
