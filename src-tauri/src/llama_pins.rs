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
// Official release API asset metadata (b13368, checked 2026-12-25).
const CUDA13: Asset = Asset {
    name: "llama-b13368-bin-win-cuda-13.5-x64.zip",
    size: 229711961,
    sha256: "587ec596e095bfdfa796197e47a8cd7116e580bf654d853f46fa5dd6e4efe70e",
};
const CUDART13: Asset = Asset {
    name: "cudart-llama-bin-win-cuda-13.5-x64.zip",
    size: 426314199,
    sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba",
};
const ROCM: Asset = Asset {
    name: "llama-b13368-bin-win-rocm-10.0-x64.zip",
    size: 445525120,
    sha256: "9c3ccbb938e3bb9eee8028ca7f5ab635448741ba2a3c0d230cf59dce91a65dcc",
};
const SYCL: Asset = Asset {
    name: "llama-b13368-bin-win-sycl-x64.zip",
    size: 178708901,
    sha256: "2a6bb583b1aad28df72e6b4dbc4984c7d680685ae02a04103f7d10d91db19bf4",
};
const OPENVINO: Asset = Asset {
    name: "llama-b13368-bin-win-openvino-2026.5.1-x64.zip",
    size: 110368431,
    sha256: "4ba0fd83d7ba6467a6b99bca5d82e3dbd76eee28f20ae0471cd825f2d1901805",
};
pub(crate) const BACKENDS: &[&str] = &[
    "cpu", "vulkan", "cuda", "cuda13", "rocm", "sycl", "openvino",
];
pub(crate) fn assets(backend: &str) -> Vec<Asset> {
    match backend {
        "cuda" => vec![CUDA, CUDART],
        "cuda13" => vec![CUDA13, CUDART13],
        "rocm" => vec![ROCM],
        "sycl" => vec![SYCL],
        "openvino" => vec![OPENVINO],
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
        for backend in BACKENDS {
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
