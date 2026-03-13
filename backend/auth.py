import os
import json
from google_auth_oauthlib.flow import Flow
from google.oauth2.credentials import Credentials
from google.auth.transport.requests import Request
from googleapiclient.discovery import build

CLIENT_SECRETS_FILE = os.path.join(os.path.dirname(__file__), '..', 'client_secret.json')
REDIRECT_URI = 'http://localhost:8000/auth/callback'
SCOPES = [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
    'https://www.googleapis.com/auth/yt-analytics-monetary.readonly',
    'https://www.googleapis.com/auth/userinfo.email',
    'openid',
]

# Almacena flows temporalmente por state
_pending_flows: dict = {}

def create_auth_url(state: str) -> str:
    flow = Flow.from_client_secrets_file(
        CLIENT_SECRETS_FILE,
        scopes=SCOPES,
        redirect_uri=REDIRECT_URI,
    )
    flow.code_verifier = None
    auth_url, _ = flow.authorization_url(
        access_type='offline',
        include_granted_scopes='false',
        prompt='consent',
        state=state,
    )
    _pending_flows[state] = flow
    return auth_url

def exchange_code(state: str, code: str) -> dict:
    flow = _pending_flows.pop(state, None)
    if not flow:
        raise ValueError("Flow no encontrado para state: " + state)
    flow.fetch_token(code=code)
    creds = flow.credentials
    return {
        'token': creds.token,
        'refresh_token': creds.refresh_token,
        'token_uri': creds.token_uri,
        'client_id': creds.client_id,
        'client_secret': creds.client_secret,
        'scopes': list(creds.scopes) if creds.scopes else SCOPES,
    }

def get_credentials(token_json: str) -> Credentials:
    data = json.loads(token_json)
    creds = Credentials(
        token=data['token'],
        refresh_token=data['refresh_token'],
        token_uri=data['token_uri'],
        client_id=data['client_id'],
        client_secret=data['client_secret'],
        scopes=data['scopes'],
    )
    if creds.expired and creds.refresh_token:
        creds.refresh(Request())
    return creds

def get_youtube_service(token_json: str):
    creds = get_credentials(token_json)
    return build('youtube', 'v3', credentials=creds)

def get_analytics_service(token_json: str):
    creds = get_credentials(token_json)
    return build('youtubeAnalytics', 'v2', credentials=creds)

def get_user_email(token_json: str) -> str:
    creds = get_credentials(token_json)
    service = build('oauth2', 'v2', credentials=creds)
    info = service.userinfo().get().execute()
    return info.get('email', '')
