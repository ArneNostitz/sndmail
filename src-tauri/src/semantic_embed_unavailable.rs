//! Stand-in for `semantic_embed` on Intel Macs, where ONNX Runtime has no
//! prebuilt library. The manager reports semantic search as unsupported there
//! and never loads an embedder; these errors only back that up.

use std::path::Path;

/// Output width of multilingual-e5-small.
pub const DIMENSIONS: usize = 384;

const UNAVAILABLE: &str = "Local semantic search is unavailable on Intel Macs.";

pub struct Embedder;

impl Embedder {
    pub fn load(_model_dir: &Path) -> Result<Self, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn embed_passages(&self, _texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        Err(UNAVAILABLE.into())
    }

    pub fn embed_query(&self, _query: &str) -> Result<Vec<f32>, String> {
        Err(UNAVAILABLE.into())
    }
}
