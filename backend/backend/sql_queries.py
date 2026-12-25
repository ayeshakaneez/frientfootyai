"""Run a SQL Server INSERT and return the ID it generated."""
import re

from sqlalchemy import text


def insert_id(db, statement, parameters):
    # SQLite tests get the ID from the cursor because SQL Server's OUTPUT syntax
    # is unavailable there.
    if db.get_bind().dialect.name == "sqlite":
        statement = re.sub(r"\bOUTPUT INSERTED\.\w+", "", statement)
        result = db.execute(text(statement), parameters)
        return result.lastrowid

    # SQL Server returns a single value, e.g. OUTPUT INSERTED.user_id.
    result = db.execute(text(statement), parameters)
    return result.scalar_one()
