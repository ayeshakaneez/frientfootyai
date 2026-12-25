"""FastAPI uses these classes to check incoming JSON and shape outgoing JSON."""

from pydantic import AliasChoices, BaseModel, EmailStr, Field, HttpUrl


class RegisterRequest(BaseModel):
    # React sends fullName. All three accepted spellings become payload.username.
    username: str = Field(
        min_length=2,
        max_length=100,
        validation_alias=AliasChoices("username", "Username", "fullName"),
    )
    email: EmailStr = Field(validation_alias=AliasChoices("email", "Email"))
    password: str = Field(
        min_length=6,
        max_length=128,
        validation_alias=AliasChoices("password", "Password"),
    )


class LoginRequest(BaseModel):
    # The sign-in form sends Email and Password. The router reads payload.email and payload.password.
    email: EmailStr = Field(validation_alias=AliasChoices("email", "Email"))
    password: str = Field(validation_alias=AliasChoices("password", "Password"))


class UserResponse(BaseModel):
    userId: int
    username: str
    email: str


class AuthResponse(BaseModel):
    success: bool
    message: str
    user: UserResponse | None = None
    favoriteToken: str | None = None


class VideoUrlRequest(BaseModel):
    video_url: HttpUrl
    user_id: int | None = None


class TeamConfirmationRequest(BaseModel):
    # React can send team names. If an ID is also sent, the router uses it first.
    team_1_name: str | None = Field(None, max_length=100)
    team_2_name: str | None = Field(None, max_length=100)
    team_1_id: int | None = None
    team_2_id: int | None = None
