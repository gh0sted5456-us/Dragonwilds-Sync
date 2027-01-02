use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("Database error: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("Archive error: {0}")]
    Archive(String),
    #[error("FOMOD error: {0}")]
    Fomod(String),
    #[error("Deployment error: {0}")]
    Deploy(String),
    #[error("Nexus API error: {0}")]
    Nexus(String),
    #[error("CurseForge API error: {0}")]
    CurseForge(String),
    #[error("Crash parser error: {0}")]
    CrashParser(String),
    #[error("Configuration error: {0}")]
    Config(String),
    #[error("Game is currently running. Please close RuneScape: Dragonwilds first.")]
    GameRunning,
    #[error("Not found: {0}")]
    NotFound(String),
    #[error("{0}")]
    Other(String),
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
