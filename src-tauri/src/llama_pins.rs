//! Release metadata verified from official ggml-org/llama.cpp GitHub assets, 2026-12-22.
//! v1.2.0/nightly-tag.txt -> b13368; then /releases/tags/b13368 (GitHub SHA-256 digests).
pub(crate) const TAG: &str = "b13368";
#[derive(Clone, Copy)]
pub(crate) struct Asset {
    pub name: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}
const CPU: Asset = Asset {
    name: "llama-b13368-bin-win-cpu-x64.zip",
    size: 27446602,
    sha256: "6ddc1b22f4d41c191097cb1474e6ccc64d76f006c2b178cb04c61e64cddc103f",
};
const VULKAN: Asset = Asset {
    name: "llama-b13368-bin-win-vulkan-x64.zip",
    size: 30696248,
    sha256: "77549767d85ad0fa04d8c5823394baad7b24ee032e2f444b065c65d51e125a07",
};
const CUDA: Asset = Asset {
    name: "llama-b13368-bin-win-cuda-12.4-x64.zip",
    size: 389543210,
    sha256: "3295675782a69300436556f588fc56c3bd09200c6c9a259aca1114c0bcd56654",
};
const CUDART: Asset = Asset {
    name: "cudart-llama-bin-win-cuda-12.4-x64.zip",
    size: 391443627,
    sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6",
};
pub(crate) fn assets(backend: &str) -> Vec<Asset> {
    match backend {
        "cuda" => vec![CUDA, CUDART],
        "vulkan" => vec![VULKAN],
        _ => vec![CPU],
    }
}
pub(crate) fn url(asset: Asset) -> String {
    format!(
        "https://github.com/ggml-org/llama.cpp/releases/download/{TAG}/{}",
        asset.name
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_supported_variants_are_immutable_and_have_hash_and_size() {
        for backend in ["cpu", "vulkan", "cuda"] {
            for a in assets(backend) {
                assert!(a.size > 0);
                assert_eq!(a.sha256.len(), 64);
                assert!(a.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
                assert!(url(a).contains("/b13368/"));
                assert!(!url(a).contains("latest"));
            }
        }
    }
}
