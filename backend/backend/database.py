import os
import re
from urllib.parse import quote_plus

import pyodbc
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker


# The project launcher sets these values before FastAPI imports this file.
SQL_SERVER = os.getenv("FOOTY_SQL_SERVER", r".\SQLEXPRESS")
SQL_DATABASE = "Friend_Footy_DB"  # Dedicated database for the D drive copy
ODBC_DRIVER = os.getenv("FOOTY_ODBC_DRIVER", "ODBC Driver 18 for SQL Server")


def _odbc_connection_string(database: str) -> str:
    return (
        f"DRIVER={{{ODBC_DRIVER}}};"
        f"SERVER={SQL_SERVER};"
        f"DATABASE={database};"
        "Trusted_Connection=yes;Encrypt=yes;TrustServerCertificate=yes;"
    )


def ensure_database_exists() -> None:
    if not re.fullmatch(r"[A-Za-z0-9_]+", SQL_DATABASE):
        raise ValueError("FOOTY_SQL_DATABASE may contain only letters, numbers, and underscores")
    # Connect to SQL Server through master before the app database exists.
    master_connection = _odbc_connection_string("master")
    connection = pyodbc.connect(master_connection, autocommit=True)
    try:
        cursor = connection.cursor()
        cursor.execute("SELECT DB_ID(?)", SQL_DATABASE)
        database_id = cursor.fetchone()[0]
        if database_id is None:
            cursor.execute(f"CREATE DATABASE [{SQL_DATABASE}]")
    finally:
        connection.close()


# At startup, create the database if needed. app.py creates any missing tables.
ensure_database_exists()
connection_settings = _odbc_connection_string(SQL_DATABASE)
SQLALCHEMY_DATABASE_URL = "mssql+pyodbc:///?odbc_connect=" + quote_plus(connection_settings)
# The engine manages connections. Each call to SessionLocal() starts a new session.
engine = create_engine(SQLALCHEMY_DATABASE_URL, pool_pre_ping=True, future=True)
SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False, future=True)


class Base(DeclarativeBase):
    pass


def get_db():
    """FastAPI passes the yielded session to a router's db parameter."""
    with SessionLocal() as database:
        yield database
    # Leaving the with block closes the session, even if the route raised an error.
