-- The course view turns metres back into degrees. A view reads its tables with the rights of its owner, but calls functions
-- with those of the reader, and PostGIS looks the projection up in its own schema. Without this, the public page only
-- works on a connection that has used the projection before. Nothing about a race is in that schema.
grant usage on schema extensions to trailguard_public;
