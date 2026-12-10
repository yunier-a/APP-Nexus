DO $$
DECLARE
  target_table text;
BEGIN
  CREATE SCHEMA IF NOT EXISTS nexus_legacy;

  FOREACH target_table IN ARRAY ARRAY['notifications', 'messages']
  LOOP
    IF to_regclass(format('public.%I', target_table)) IS NOT NULL
       AND NOT EXISTS (
         SELECT 1
         FROM information_schema.columns AS cols
         WHERE cols.table_schema = 'public'
           AND cols.table_name = target_table
           AND cols.column_name = 'recipient_id'
       ) THEN
      IF to_regclass(format('nexus_legacy.%I', target_table)) IS NOT NULL THEN
        RAISE EXCEPTION 'La tabla public.% ya es incompatible y nexus_legacy.% ya existe; conserva o renombra esa tabla antes de desplegar.', target_table, target_table;
      END IF;
      EXECUTE format('ALTER TABLE public.%I SET SCHEMA nexus_legacy', target_table);
    END IF;
  END LOOP;
END;
$$;

CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);

CREATE TABLE IF NOT EXISTS posts (
  id text PRIMARY KEY,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  author_handle text NOT NULL,
  author_avatar_key text NOT NULL DEFAULT 'aria',
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  image_data text,
  image_key text,
  format text NOT NULL DEFAULT 'Post' CHECK (format IN ('Post', 'Reel', 'Story')),
  filter text NOT NULL DEFAULT 'Original' CHECK (filter IN ('Original', 'Neón', 'Cálido', 'B&N')),
  verified boolean NOT NULL DEFAULT false,
  base_likes integer NOT NULL DEFAULT 0 CHECK (base_likes >= 0),
  share_count integer NOT NULL DEFAULT 0 CHECK (share_count >= 0),
  is_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS posts_created_at_idx ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS posts_user_id_idx ON posts(user_id);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(post_id, user_id)
);

CREATE TABLE IF NOT EXISTS post_saves (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(post_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id text PRIMARY KEY,
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  author_name text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS comments_post_created_idx ON comments(post_id, created_at);

CREATE TABLE IF NOT EXISTS follows (
  follower_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  followed_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(follower_id, followed_id),
  CHECK (follower_id <> followed_id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  type text NOT NULL CHECK (type IN ('likes', 'mentions', 'follows', 'earnings', 'comments', 'messages')),
  body text NOT NULL,
  post_id text REFERENCES posts(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_recipient_created_idx ON notifications(recipient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY,
  sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages(sender_id, recipient_id, created_at);
CREATE INDEX IF NOT EXISTS messages_recipient_unread_idx ON messages(recipient_id, read_at) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS live_rooms (
  id text PRIMARY KEY,
  host_id uuid REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT 'Tech & Design Hub',
  gifts_sent integer NOT NULL DEFAULT 0 CHECK (gifts_sent >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO live_rooms (id, title) VALUES ('main', 'Tech & Design Hub') ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS live_messages (
  id text PRIMARY KEY,
  room_id text NOT NULL REFERENCES live_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 240),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS live_messages_room_created_idx ON live_messages(room_id, created_at DESC);

CREATE TABLE IF NOT EXISTS live_stage_members (
  room_id text NOT NULL REFERENCES live_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(room_id, user_id)
);

CREATE TABLE IF NOT EXISTS call_logs (
  id text PRIMARY KEY,
  caller_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  call_type text NOT NULL CHECK (call_type IN ('voice-call', 'video-call')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

INSERT INTO posts (
  id, author_name, author_handle, author_avatar_key, body, image_key,
  format, verified, base_likes, share_count, is_seed
) VALUES
  ('p1', 'Aria Chen', '@ariachen', 'aria',
   '¡Proyecto del pabellón en la azotea de Tokio finalmente terminado! 🏢✨ #arquitectura #diseño',
   'pavilion', 'Post', true, 14200, 840, true),
  ('p2', 'Marcus Reid', '@marcusreid', 'marcus',
   'Luz dorada de la tarde sobre hormigón visto y vidrio limpio. Menos es más. #minimalismo #estudio',
   'house', 'Post', true, 8930, 312, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO comments (id, post_id, author_name, body) VALUES
  ('seed-comment-p1-1', 'p1', 'Marcos Silva', 'Esa iluminación LED cian y violeta quedó increíble.'),
  ('seed-comment-p1-2', 'p1', 'Elena Vance', '¡Necesitamos un tour en vivo desde ahí!'),
  ('seed-comment-p2-1', 'p2', 'Aria Chen', 'La integración con el jardín urbano es impecable.')
ON CONFLICT (id) DO NOTHING;
