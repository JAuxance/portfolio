-- v2 schema, first cut: site content, the book, and admin authentication.
--
-- Everything lives in the `app` schema (created by sqlx before this runs, see
-- sqlx.toml). v1's Prisma tables in `public` are never touched.
--
-- Conventions: uuid keys, timestamptz, `position` for manual ordering,
-- `_en` / `_fr` column pairs for bilingual copy, text + CHECK instead of enum
-- types (adding a value is then a one-line migration), and `legacy_id` holding
-- the v1 cuid of imported rows.

CREATE TABLE app.profile (
    -- Singleton: the only possible key is `true`.
    id               boolean PRIMARY KEY DEFAULT true CHECK (id),
    name             text NOT NULL,
    handle           text NOT NULL,
    email_public     text NOT NULL,
    github           text,
    linkedin         text,
    twitter          text,
    readcv           text,
    abstract_en      text NOT NULL,
    abstract_fr      text NOT NULL,
    contact_blurb_en text NOT NULL,
    contact_blurb_fr text NOT NULL,
    default_locale   text NOT NULL DEFAULT 'en' CHECK (default_locale IN ('en', 'fr')),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.now_item (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id  text UNIQUE,
    label      text NOT NULL,
    title_en   text NOT NULL,
    title_fr   text NOT NULL,
    body_en    text NOT NULL,
    body_fr    text NOT NULL,
    stack      text NOT NULL DEFAULT '',
    position   integer NOT NULL,
    published  boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.project (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id        text UNIQUE,
    slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    name_en          text NOT NULL,
    name_fr          text NOT NULL,
    tagline_en       text NOT NULL,
    tagline_fr       text NOT NULL,
    status           text NOT NULL CHECK (status IN ('building', 'shipped', 'learning', 'studying', 'essay')),
    stack            text[] NOT NULL DEFAULT '{}',
    live_url         text,
    repo_url         text,
    featured         boolean NOT NULL DEFAULT false,
    position         integer NOT NULL,
    published        boolean NOT NULL DEFAULT true,
    -- Typed JSON, validated by the API before it is written:
    --   context:      [{ "en": …, "fr": … }]                       one entry per paragraph
    --   architecture: [{ "layer", "primary", "notes": {en, fr} }]
    --   decisions:    [{ "n", "title": {en, fr}, "body": {en, fr} }]
    --   lessons:      [{ "label", "text": {en, fr} }]
    context          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(context) = 'array'),
    architecture     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(architecture) = 'array'),
    decisions        jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(decisions) = 'array'),
    lessons          jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(lessons) = 'array'),
    hero_media       text,
    timeline_en      text,
    timeline_fr      text,
    role_en          text,
    role_fr          text,
    team_en          text,
    team_fr          text,
    context_label_en text,
    context_label_fr text,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);

-- At most one featured project (v1 enforced this in application code only).
CREATE UNIQUE INDEX project_single_featured_idx ON app.project ((true)) WHERE featured;

CREATE TABLE app.research_topic (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id  text UNIQUE,
    number     text NOT NULL,
    title_en   text NOT NULL,
    title_fr   text NOT NULL,
    body_en    text NOT NULL,
    body_fr    text NOT NULL,
    position   integer NOT NULL,
    published  boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.reference (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id  text UNIQUE,
    citation   text NOT NULL,
    position   integer NOT NULL,
    published  boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.trajectory_station (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id      text UNIQUE,
    year           text NOT NULL,
    institution_en text NOT NULL,
    institution_fr text NOT NULL,
    objective_en   text NOT NULL,
    objective_fr   text NOT NULL,
    state          text NOT NULL CHECK (state IN ('past', 'current', 'planned', 'goal')),
    position       integer NOT NULL,
    updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.book (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id    text UNIQUE,
    slug         text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    title        text NOT NULL,
    subtitle     text,
    description  text,
    language     text NOT NULL DEFAULT 'fr' CHECK (language IN ('en', 'fr')),
    status       text NOT NULL DEFAULT 'writing' CHECK (status IN ('writing', 'paused', 'complete')),
    -- 0 means "no target" (v1 allowed it, and the site then hides the progress bar).
    target_words integer NOT NULL DEFAULT 50000 CHECK (target_words >= 0),
    published    boolean NOT NULL DEFAULT false,
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.chapter (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id    text UNIQUE,
    book_id      uuid NOT NULL REFERENCES app.book (id) ON DELETE CASCADE,
    slug         text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    title        text NOT NULL,
    summary      text,
    content_html text NOT NULL DEFAULT '',
    word_count   integer NOT NULL DEFAULT 0 CHECK (word_count >= 0),
    status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published')),
    position     integer NOT NULL,
    published_at timestamptz,
    -- Incremented on every content save; lets the editor detect a stale tab.
    version      integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (book_id, slug)
);

CREATE INDEX chapter_book_position_idx ON app.chapter (book_id, position);

-- Every saved version of a chapter. Revision 0 of an imported chapter is its
-- v1 content exactly as stored, before sanitising: nothing can be lost.
CREATE TABLE app.chapter_revision (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    chapter_id   uuid NOT NULL REFERENCES app.chapter (id) ON DELETE CASCADE,
    version      integer NOT NULL CHECK (version >= 0),
    title        text NOT NULL,
    content_html text NOT NULL,
    word_count   integer NOT NULL CHECK (word_count >= 0),
    source       text NOT NULL DEFAULT 'editor' CHECK (source IN ('editor', 'legacy_import')),
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (chapter_id, version)
);

CREATE TABLE app.admin_user (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_id      text UNIQUE,
    email          text NOT NULL UNIQUE CHECK (email = lower(email)),
    -- Argon2id PHC string, or the bcrypt hash carried over from v1 until first login.
    password_hash  text NOT NULL,
    totp_secret    text,
    totp_enabled   boolean NOT NULL DEFAULT false,
    -- Last accepted TOTP time step: a code is never accepted twice.
    totp_last_step bigint,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT totp_enabled OR totp_secret IS NOT NULL)
);

CREATE TABLE app.session (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES app.admin_user (id) ON DELETE CASCADE,
    -- SHA-256 of the cookie value; the token itself is never stored.
    token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
    csrf_token   text NOT NULL,
    user_agent   text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at   timestamptz NOT NULL
);

CREATE INDEX session_user_id_idx ON app.session (user_id);
CREATE INDEX session_expires_at_idx ON app.session (expires_at);

-- Small key/value store for one-off flags (e.g. "legacy import is locked").
CREATE TABLE app.setting (
    key        text PRIMARY KEY,
    value      text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
