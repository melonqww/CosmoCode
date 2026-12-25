// Public LFS blob metadata verified against immutable repository revisions.
// Do not replace these pins with branch-head URLs or infer companion compatibility by filename.
static PINS: [Pin; 33] = [
    Pin {
        repo: "QuantStack/Qwen-Image-GGUF",
        revision: "257f261fa92593bed760aa6fa3f7921a49fea00f",
        family: "Qwen",
        name: "Qwen Image",
        billions: 20.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "Qwen_Image-Q2_K.gguf",
                    bytes: 7062518304,
                    sha: "a857b69b74337995224476244b8f652a32d28d1d330e405eaf8bd7ea3fe3fa6c",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "Qwen_Image-Q3_K_M.gguf",
                    bytes: 9679567392,
                    sha: "d9958f02f4ff618de4c81e35c2455e1718c24e0b64825fff5d4add5567712830",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "Qwen_Image-Q3_K_S.gguf",
                    bytes: 8952609312,
                    sha: "64c7bc4206b892379b2f1594fd48da1279c1ae2bd0e3e5709794cbbd01eb5154",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "Qwen_Image-Q4_0.gguf",
                    bytes: 11852773920,
                    sha: "ab0f20d548f3bfb197ec0f0f61c15acc2f0f865495fee2941c658fef4391cd61",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "Qwen_Image-Q4_1.gguf",
                    bytes: 12843678240,
                    sha: "63eedb27944704a96d8872fb830922380db2fd4057062f2b82222b7c41b79b5f",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "Qwen_Image-Q4_K_M.gguf",
                    bytes: 13065746976,
                    sha: "645473886d7dbb0103f84c563c798f7b0867293d919752d4d6be6a432b0bc988",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "Qwen_Image-Q4_K_S.gguf",
                    bytes: 12140608032,
                    sha: "100a0c34861afe78aac5bb432f89d792a40ae1eddbbe48d4d3dfaac69cd5bfca",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "Qwen_Image-Q5_0.gguf",
                    bytes: 14400813600,
                    sha: "b2016059e8f053ca730b43fb2184fc1c84123858bd41663d9607265fa5d49670",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "Qwen_Image-Q5_1.gguf",
                    bytes: 15391717920,
                    sha: "cd7adda59697ee3786ab75b482ce2a411a02d1f35034aeb981fb9bf0fcfadb3d",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "Qwen_Image-Q5_K_M.gguf",
                    bytes: 14934899232,
                    sha: "e4e95109fa78049c411b4fdbe058dcd8f285b5da683aab96d62618c84b482ced",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "Qwen_Image-Q5_K_S.gguf",
                    bytes: 14117698080,
                    sha: "9f53c79e3e22bb89a62406986b4734e197fa3c7f15522dad89a167b4026e8e1e",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "Qwen_Image-Q6_K.gguf",
                    bytes: 16824990240,
                    sha: "0c60643ee869161ee7acd530f7faf1cb2361f131e1ebae27b95fdc481b6df2b2",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "Qwen_Image-Q8_0.gguf",
                    bytes: 21761817120,
                    sha: "43142b32778dc0568c27395abc6f8291ac53f1de0b98eed919712cf161f248de",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Qwen-Image",
                revision: "1f12b17be14c89b026c51a91d67c32f84bb047bc",
                blob: Blob {
                    path: "split_files/vae/qwen_image_vae.safetensors",
                    bytes: 253806246,
                    sha: "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f",
                },
                filename: "qwen_image_vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Comfy-Org/Qwen-Image",
                revision: "1f12b17be14c89b026c51a91d67c32f84bb047bc",
                blob: Blob {
                    path: "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
                    bytes: 9384670680,
                    sha: "cb5636d852a0ea6a9075ab1bef496c0db7aef13c02350571e388aea959c5c0b4",
                },
                filename: "qwen_2.5_vl_7b_fp8_scaled.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 2.5,
            flow_shift: 3.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/Qwen-Image-2.1-GGUF",
        revision: "0bca76da6edd8a18211e9717454615c1bbaaf6ed",
        family: "Qwen",
        name: "Qwen Image 2.1",
        billions: 0.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "qwen_image_2.1-Q2_K.gguf",
                    bytes: 2561716256,
                    sha: "5f79e41d3424abb230ee1486e1f4adab1b07c8c0fd10601fc402fe9890443fe6",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "qwen_image_2.1-Q3_K.gguf",
                    bytes: 3270553632,
                    sha: "5a6352cb450d334ba17a9d18c7fd8c3e774799245b9da0f963ce0c6624deb758",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "qwen_image_2.1-Q4_0.gguf",
                    bytes: 4197494816,
                    sha: "8d992dc95dcbf13196a4aca893697fb56a5c9263e19e7b40c898be2cf29e9147",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "qwen_image_2.1-Q4_K.gguf",
                    bytes: 4197494816,
                    sha: "29f9c83c249ff0292fb2943fceddfa2319b446601866c82a4f8be062abea72c2",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "qwen_image_2.1-Q5_0.gguf",
                    bytes: 5069910048,
                    sha: "8dfeb1ee091a5d7c7d8191f69723254f031de8fe67ec219a21bf7df57590ab43",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "qwen_image_2.1-Q6_K.gguf",
                    bytes: 5996851232,
                    sha: "1c51d1a8e6cf2b215719dea0c4f0f4cbfff9214a1c7571e57913f57d6a9c3c12",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "qwen_image_2.1-Q8_0.gguf",
                    bytes: 7687155744,
                    sha: "f8b244b00937f0e444a40dbf7866460871b89b30142594973b6012d1b471dc0a",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Qwen-Image-2.1",
                revision: "aacf31a6d48e707f352ecba714cee0680da3479b",
                blob: Blob {
                    path: "vae/qwen_image_2.1_vae_bf16.safetensors",
                    bytes: 675509688,
                    sha: "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9",
                },
                filename: "qwen_image_2.1_vae_bf16.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-8B-Instruct-GGUF",
                revision: "f982a07559d4a2f6c8744d840bf6fccab30eea96",
                blob: Blob {
                    path: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
                    bytes: 5027784800,
                    sha: "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
                },
                filename: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 6.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/Z-Image-Turbo-GGUF",
        revision: "c61c0e422dc8b541b7548cf33a4ef8302b0f8085",
        family: "Z-Image",
        name: "Z-Image Turbo",
        billions: 6.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "z_image_turbo-Q2_K.gguf",
                    bytes: 2592442304,
                    sha: "a9cf1b0368e24c2f9d542d2951c01f6f7fc85ed8c9ed39b5b37b15375508d58a",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "z_image_turbo-Q3_K.gguf",
                    bytes: 3143559104,
                    sha: "4b44bdaa7814f20d7cf144e3939bd93aa32f50660204dd0c2aea5c5376232980",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "z_image_turbo-Q4_0.gguf",
                    bytes: 3683370944,
                    sha: "2bc57986874c84f7ec6d02d9d7070a53b0029954a0e38a6e1342eb91095572f5",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "z_image_turbo-Q4_K.gguf",
                    bytes: 3864250304,
                    sha: "14b375ab4f226bc5378f68f37e899ef3c2242b8541e61e2bc1aff40976086fbd",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "z_image_turbo-Q5_0.gguf",
                    bytes: 4542547904,
                    sha: "12b4a5c064cf8a0fa45d665c5b399d43effbcbeb37748d028d0d0d0fc34c2255",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "z_image_turbo-Q6_K.gguf",
                    bytes: 5263239104,
                    sha: "319f627beac8059b7546f36a7b4d5097b7f4ee6a1fc37585d0f75ca1d12d01af",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "z_image_turbo-Q8_0.gguf",
                    bytes: 6577440704,
                    sha: "df1c5baa86d1398c979495a6072dbcee79444fdb884a2445582ba0769c44e9a1",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
                revision: "a06e946bb6b655725eafa393f4a9745d460374c9",
                blob: Blob {
                    path: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
                    bytes: 2497281120,
                    sha: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
                },
                filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 8,
        },
    },
    Pin {
        repo: "unsloth/Z-Image-GGUF",
        revision: "a84a5f4e7dcff6bc446c0a54a477a4a21aa800b0",
        family: "Z-Image",
        name: "Z-Image Base",
        billions: 6.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "z-image-BF16.gguf",
                    bytes: 12311939136,
                    sha: "82eebf65df40cb09cf29094e30b3cdf7b628e873b7fe5f32023ddb6f0188490c",
                },
            ),
            (
                "F16",
                Blob {
                    path: "z-image-F16.gguf",
                    bytes: 12311939136,
                    sha: "9e1d3fd6f88e00eda20932b860e2369dbe26b412f196dbf7cf63e4665fe61965",
                },
            ),
            (
                "Q2_K",
                Blob {
                    path: "z-image-Q2_K.gguf",
                    bytes: 2311657536,
                    sha: "e8dd7a5d36bc85c986f666d8e381b453a23b2af07fb611619d8e8b655b4187f3",
                },
            ),
            (
                "Q3_K_L",
                Blob {
                    path: "z-image-Q3_K_L.gguf",
                    bytes: 4605642816,
                    sha: "6f59c9176e7207bd0b6c8f0838b7e7552282d1afeb8a8b80e19e08657e8cf5f9",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "z-image-Q3_K_M.gguf",
                    bytes: 3334564416,
                    sha: "77f1e77261cbc1e2a2ed2391f3303cfaffe1f33c2a68edafd32244bfd0a54c55",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "z-image-Q3_K_S.gguf",
                    bytes: 4361818176,
                    sha: "97b718afb754c16062e9d8ec9e3e53040be7eb3c28295c195e5b9058a821d3da",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "z-image-Q4_0.gguf",
                    bytes: 4585244736,
                    sha: "b01b5433eed8d8264824a6eda366166952c8ea4c13ce3c107c88da8909327320",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "z-image-Q4_1.gguf",
                    bytes: 4850665536,
                    sha: "2f8ac42be364d155e2e7e224456cc7b23e6f55a41c08559ae38a97b2e7ef5934",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "z-image-Q4_K_M.gguf",
                    bytes: 3850115136,
                    sha: "e7fe0cd70917d8f266df936672210b5397bca8092a22608cf2c1fdc266f78a8c",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "z-image-Q4_K_S.gguf",
                    bytes: 4789148736,
                    sha: "d400d05ee598c9f556b89d01824dedb019ea5f7b8bd2f7fa0be5212e3cc192ab",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "z-image-Q5_0.gguf",
                    bytes: 5263542336,
                    sha: "f33b82eec2049549698403dcb36bdfea6137982d864ffccf88d9b5fb367777dd",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "z-image-Q5_1.gguf",
                    bytes: 5528963136,
                    sha: "c44de84e2b4e5b119fab882c8f588ba852561a6d952b239c50719fe7c825a115",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "z-image-Q5_K_M.gguf",
                    bytes: 5576771136,
                    sha: "632265e4765fbb6cae7a3f95de3d90802ae74c5511f61855e42ec2672e07d3df",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "z-image-Q5_K_S.gguf",
                    bytes: 5291274816,
                    sha: "edaac89f9bd5e0ad5006ba5559c5a158aa4700a285c6b14c1e824525514dc4d3",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "z-image-Q6_K.gguf",
                    bytes: 6102927936,
                    sha: "0b9be4cfcd23e57ef1b2a1802d0a1633c7ddfff09abe394c2bf35f5fd52cc6b5",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "z-image-Q8_0.gguf",
                    bytes: 7224707136,
                    sha: "a51d4e36f84caa972e0eff65e8bd2961add14374d8a7038a51eefea2fe45f2c9",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
                revision: "a06e946bb6b655725eafa393f4a9745d460374c9",
                blob: Blob {
                    path: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
                    bytes: 2497281120,
                    sha: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
                },
                filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 5.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/FLUX.1-dev-gguf",
        revision: "f7bc04e43c9f7e1745af972618af6af5a39d0333",
        family: "FLUX",
        name: "FLUX.1 Dev",
        billions: 12.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "flux1-dev-q2_k.gguf",
                    bytes: 4151878816,
                    sha: "616422ef06d522b7f324e72cbd8f9f2058ea0449cae4fbac04a6357542f1eef0",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "flux1-dev-q3_k.gguf",
                    bytes: 5353792672,
                    sha: "5c49d16134e8b69b73abe88e70d5ba8aabf2f01e5aa8c725e8941d60249a8d45",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "flux1-dev-q4_0.gguf",
                    bytes: 6925526176,
                    sha: "76f39405137fea92a617d83f5a9721870a03d1e75f233dc96b59cd50bbb45152",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "flux1-dev-q4_k.gguf",
                    bytes: 6925526176,
                    sha: "962d536a2a51342b4793e46cb2c491f3ea5fa62a66fbfc38684638fa7bff646b",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux1-dev-q8_0.gguf",
                    bytes: 12842640544,
                    sha: "f1a060bfcd0b5f57dbb0026ae123dc7ac3651972a9c3283e0e40026fb5fa6952",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "clip_l",
                repo: "comfyanonymous/flux_text_encoders",
                revision: "6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5",
                blob: Blob {
                    path: "clip_l.safetensors",
                    bytes: 246144152,
                    sha: "660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd",
                },
                filename: "clip_l.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "city96/t5-v1_1-xxl-encoder-gguf",
                revision: "005a6ea51a7d0b84d677b3e633bb52a8c85a83d9",
                blob: Blob {
                    path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
                    bytes: 2896123072,
                    sha: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4",
                },
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/FLUX.1-schnell-gguf",
        revision: "6aed6e76e52ba97c0050cbb5b595bfb779a19545",
        family: "FLUX",
        name: "FLUX.1 Schnell",
        billions: 12.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "flux1-schnell-q2_k.gguf",
                    bytes: 4110959520,
                    sha: "e23c3c58b5475937419dd34ec0ccac301d8348ceadd7838eb367e6ce9329c836",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "flux1-schnell-q3_k.gguf",
                    bytes: 5312873376,
                    sha: "2d30aa9b115ad70ddca447cffd4bfd23ec2f50cf4d56e75cef2f6cd65f80816d",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "flux1-schnell-q4_0.gguf",
                    bytes: 6884606880,
                    sha: "4f30741d2bfc786c92934ce925fcb0a43df3441e76504b797c3d5d5f0878fa6f",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "flux1-schnell-q4_k.gguf",
                    bytes: 6884606880,
                    sha: "619697cc4c2bf587416aa1afa98d474a44c80eb4e3a3f64ea8f99ab0ed9adb7a",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux1-schnell-q8_0.gguf",
                    bytes: 12801721248,
                    sha: "098c424cfa97526d9227da984563ad1509298f7573458ed210cd5ba0220ab635",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "clip_l",
                repo: "comfyanonymous/flux_text_encoders",
                revision: "6af2a98e3f615bdfa612fbd85da93d1ed5f69ef5",
                blob: Blob {
                    path: "clip_l.safetensors",
                    bytes: 246144152,
                    sha: "660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd",
                },
                filename: "clip_l.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "city96/t5-v1_1-xxl-encoder-gguf",
                revision: "005a6ea51a7d0b84d677b3e633bb52a8c85a83d9",
                blob: Blob {
                    path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
                    bytes: 2896123072,
                    sha: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4",
                },
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "city96/FLUX.2-dev-gguf",
        revision: "ade5d688ddab0d9cf4a5b01bf4321e01c115020d",
        family: "FLUX",
        name: "FLUX.2 Dev",
        billions: 32.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "flux2-dev-BF16.gguf",
                    bytes: 64446616544,
                    sha: "98cdfcb10d6ed5a860f7169fb234138560cda4af158a70848d155d203f0acac4",
                },
            ),
            (
                "Q2_K",
                Blob {
                    path: "flux2-dev-Q2_K.gguf",
                    bytes: 12858250208,
                    sha: "b9d1f9388a328efa01a7dfc2155e45fac584d20db11ef0436a9558a07ecbc83a",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "flux2-dev-Q3_K_M.gguf",
                    bytes: 15960134624,
                    sha: "3b89f770a43ab091e6c2a33186d87b4a059d8f74d00db239834ecc27ed368fb8",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "flux2-dev-Q3_K_S.gguf",
                    bytes: 15779648480,
                    sha: "ecc594314cb0a27d97c3163a5d2555c2814446e92a82604d735050f8e4d5c37c",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "flux2-dev-Q4_0.gguf",
                    bytes: 19299128288,
                    sha: "b750825b6fab2fd491e911d5f99f11e8f3efc9cbf8a2b1225293d26af9c0090a",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "flux2-dev-Q4_1.gguf",
                    bytes: 21262062560,
                    sha: "6cec0f4f131e23c013f1d749e6688005babeee5acf37493bfaaf6c06b73ef9d5",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "flux2-dev-Q4_K_M.gguf",
                    bytes: 20082414560,
                    sha: "fca680c7b221a713b5cf7db6cf6b33474875320ee61f4c585bc33fe391dab9a6",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "flux2-dev-Q4_K_S.gguf",
                    bytes: 19299128288,
                    sha: "b9c1c8295ed044f54c3a9894a800e003b4ecc94bfb0f63192b68bafc232c2b27",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "flux2-dev-Q5_0.gguf",
                    bytes: 23224996832,
                    sha: "9d0e70190be3b8d0ee6dd8103694653823f7a25454044ca872913343b11bdd49",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "flux2-dev-Q5_1.gguf",
                    bytes: 25187931104,
                    sha: "6bf0606386ca72720b453396f198a7150cf1a57a7ac408373ebeca65c2e02600",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "flux2-dev-Q5_K_M.gguf",
                    bytes: 24057238496,
                    sha: "041abd6a1dc300224a2479a26e722129337368a70ffdc027be8ddab5c90c5e69",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "flux2-dev-Q5_K_S.gguf",
                    bytes: 23224996832,
                    sha: "81b4da2546746cdf475c71334a9380f98ef71501096e47e75daa53536c411361",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "flux2-dev-Q6_K.gguf",
                    bytes: 27396232160,
                    sha: "0a662e0303d65b7da4741c7bc54bbccd4d7fc17b23e71ced36d177467f4a0ef1",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux2-dev-Q8_0.gguf",
                    bytes: 35002602464,
                    sha: "09d005300dd8dcbbd489bb75ada6254145c84c2c9c3d7cc1829e3c5dedcb42ce",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF",
                revision: "b750ec2299225e492f1bd27cab88a0a595fa848f",
                blob: Blob {
                    path: "Mistral-Small-3.2-24B-Instruct-2506-Q4_K_M.gguf",
                    bytes: 14333922848,
                    sha: "a3cc56310807ed0d145eaf9f018ccda9ae7ad8edb41ec870aa2454b0d4700b3c",
                },
                filename: "Mistral-Small-3.2-24B-Instruct-2506-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/FLUX.2-klein-4B-GGUF",
        revision: "3b1f5a9dc3abb32238b053aeb3d823c30afdacbd",
        family: "FLUX",
        name: "FLUX.2 Klein 4B",
        billions: 4.0,
        variants: &[
            (
                "Q4_0",
                Blob {
                    path: "flux-2-klein-4b-Q4_0.gguf",
                    bytes: 2460378560,
                    sha: "d1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux-2-klein-4b-Q8_0.gguf",
                    bytes: 4300629440,
                    sha: "0bba6951258ec8f92d51114a8fa13e66828297bfff58a738f52729b3ef66fa28",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Qwen3-4B-GGUF",
                revision: "22c9fc8a8c7700b76a1789366280a6a5a1ad1120",
                blob: Blob {
                    path: "Qwen3-4B-Q4_K_M.gguf",
                    bytes: 2497281312,
                    sha: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
                },
                filename: "Qwen3-4B-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/FLUX.2-klein-base-4B-GGUF",
        revision: "d12671125306ca6b5f6db1b33ed4c80c8511a53f",
        family: "FLUX",
        name: "FLUX.2 Klein Base 4B",
        billions: 4.0,
        variants: &[
            (
                "Q4_0",
                Blob {
                    path: "flux-2-klein-base-4b-Q4_0.gguf",
                    bytes: 2460378560,
                    sha: "c3a2854510677b7aa37dd7547d908c54889a76c6d6aa3ffe902fcaa092d1328b",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux-2-klein-base-4b-Q8_0.gguf",
                    bytes: 4300629440,
                    sha: "197fbc64147d4f0a0ddf4c9e667b05a3790a73ed12f92d391f0f4d286ee30fe8",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Qwen3-4B-GGUF",
                revision: "22c9fc8a8c7700b76a1789366280a6a5a1ad1120",
                blob: Blob {
                    path: "Qwen3-4B-Q4_K_M.gguf",
                    bytes: 2497281312,
                    sha: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a",
                },
                filename: "Qwen3-4B-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 4.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "silveroxides/Chroma-GGUF",
        revision: "f73313e53e7c07bc68957bd58d350d7a941ce57b",
        family: "Chroma",
        name: "Chroma Unlocked v40",
        billions: 0.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "chroma-unlocked-v40/chroma-unlocked-v40-BF16.gguf",
                    bytes: 17804202144,
                    sha: "066cc2a32270219fbf38624a48db813ab77667334b6c3d128d45af3622b8b382",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "chroma-unlocked-v40/chroma-unlocked-v40-Q4_0.gguf",
                    bytes: 5432053920,
                    sha: "c54af28983a22ee96f6ee46aa29eadc1ab35424d20894ff1504c463776f36cba",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "chroma-unlocked-v40/chroma-unlocked-v40-Q8_0.gguf",
                    bytes: 9735409824,
                    sha: "7945f10bc7c33cbf4178a12afc573588ff5483e7f3dad780066abbc46ab01b27",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "city96/t5-v1_1-xxl-encoder-gguf",
                revision: "005a6ea51a7d0b84d677b3e633bb52a8c85a83d9",
                blob: Blob {
                    path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
                    bytes: 2896123072,
                    sha: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4",
                },
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 4.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "CompVis/stable-diffusion-v-1-4-original",
        revision: "f0bb45b49990512c454cf2c5670b0952ef2f9c71",
        family: "Stable Diffusion",
        name: "Stable Diffusion 1.4",
        billions: 0.0,
        variants: &[(
            "CHECKPOINT",
            Blob {
                path: "sd-v1-4.ckpt",
                bytes: 4265380512,
                sha: "fe4efff1e174c627256e44ec2991ba279b3816e364b49f9be2abc0b3ff3f8556",
            },
        )],
        companions: &[],
        recipe: Recipe {
            checkpoint: true,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 512,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "stable-diffusion-v1-5/stable-diffusion-v1-5",
        revision: "451f4fe16113bff5a5d2269ed5ad43b0592e9a14",
        family: "Stable Diffusion",
        name: "Stable Diffusion 1.5",
        billions: 0.0,
        variants: &[(
            "CHECKPOINT",
            Blob {
                path: "v1-5-pruned-emaonly.safetensors",
                bytes: 4265146304,
                sha: "6ce0161689b3853acaa03779ec93eafe75a02f4ced659bee03f50797806fa2fa",
            },
        )],
        companions: &[],
        recipe: Recipe {
            checkpoint: true,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 512,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "Manojb/stable-diffusion-2-1-base",
        revision: "0094d483a120f3f33dafbd187ea4aa60d10de75c",
        family: "Stable Diffusion",
        name: "Stable Diffusion 2.1 Base",
        billions: 0.0,
        variants: &[(
            "CHECKPOINT",
            Blob {
                path: "v2-1_512-ema-pruned.safetensors",
                bytes: 5214604494,
                sha: "df955bdf6b682338ea9b55dfc0d8f3475aadf4836e204893d28b82355e0956d2",
            },
        )],
        companions: &[],
        recipe: Recipe {
            checkpoint: true,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 512,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "stabilityai/sd-turbo",
        revision: "b261bac6fd2cf515557d5d0707481eafa0485ec2",
        family: "Stable Diffusion",
        name: "SD Turbo",
        billions: 0.0,
        variants: &[(
            "CHECKPOINT",
            Blob {
                path: "sd_turbo.safetensors",
                bytes: 5214561328,
                sha: "3f067a1b943cf162f2b8f8588f6cf5824bd5b4c7d1d88d87164b9ca123616549",
            },
        )],
        companions: &[],
        recipe: Recipe {
            checkpoint: true,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 512,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "stabilityai/stable-diffusion-xl-base-1.0",
        revision: "462165984030d82259a11f4367a4eed129e94a7b",
        family: "Stable Diffusion",
        name: "SDXL Base 1.0",
        billions: 0.0,
        variants: &[(
            "CHECKPOINT",
            Blob {
                path: "sd_xl_base_1.0.safetensors",
                bytes: 6938078334,
                sha: "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b",
            },
        )],
        companions: &[Companion {
            role: "vae",
            repo: "madebyollin/sdxl-vae-fp16-fix",
            revision: "207b116dae70ace3637169f1ddd2434b91b3a8cd",
            blob: Blob {
                path: "sdxl_vae.safetensors",
                bytes: 334641162,
                sha: "235745af8d86bf4a4c1b5b4f529868b37019a10f7c0b2e79ad0abca3a22bc6e1",
            },
            filename: "sdxl_vae.safetensors",
        }],
        recipe: Recipe {
            checkpoint: true,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "stabilityai/sdxl-turbo",
        revision: "71153311d3dbb46851df1931d3ca6e939de83304",
        family: "Stable Diffusion",
        name: "SDXL Turbo",
        billions: 0.0,
        variants: &[
            (
                "CHECKPOINT",
                Blob {
                    path: "sd_xl_turbo_1.0.safetensors",
                    bytes: 13875761366,
                    sha: "2e58e3704b4c0831bf848e0507c9b5ff2cd8d007b8d0719dba3874156f631050",
                },
            ),
            (
                "F16",
                Blob {
                    path: "sd_xl_turbo_1.0_fp16.safetensors",
                    bytes: 6938081905,
                    sha: "e869ac7d6942cb327d68d5ed83a40447aadf20e0c3358d98b2cc9e270db0da26",
                },
            ),
        ],
        companions: &[Companion {
            role: "vae",
            repo: "madebyollin/sdxl-vae-fp16-fix",
            revision: "207b116dae70ace3637169f1ddd2434b91b3a8cd",
            blob: Blob {
                path: "sdxl_vae.safetensors",
                bytes: 334641162,
                sha: "235745af8d86bf4a4c1b5b4f529868b37019a10f7c0b2e79ad0abca3a22bc6e1",
            },
            filename: "sdxl_vae.safetensors",
        }],
        recipe: Recipe {
            checkpoint: true,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 512,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "Comfy-Org/stable-diffusion-3.5",
        revision: "934251d1e6168bcb45a069abc5bd5cdd5f8fea00",
        family: "Stable Diffusion",
        name: "Stable Diffusion 3.5 Large FP8",
        billions: 8.0,
        variants: &[(
            "FP8_SCALED",
            Blob {
                path: "sd3.5_large_fp8_scaled.safetensors",
                bytes: 14934922866,
                sha: "5ad94d6f951556b1ab6b75930fd4effbafaf3130fe9df440e7f2d05a220dd1be",
            },
        )],
        companions: &[
            Companion {
                role: "clip_l",
                repo: "Comfy-Org/stable-diffusion-3.5",
                revision: "934251d1e6168bcb45a069abc5bd5cdd5f8fea00",
                blob: Blob {
                    path: "text_encoders/clip_l.safetensors",
                    bytes: 246144152,
                    sha: "660c6f5b1abae9dc498ac2d21e1347d2abdb0cf6c0c0c8576cd796491d9a6cdd",
                },
                filename: "clip_l.safetensors",
            },
            Companion {
                role: "clip_g",
                repo: "Comfy-Org/stable-diffusion-3.5",
                revision: "934251d1e6168bcb45a069abc5bd5cdd5f8fea00",
                blob: Blob {
                    path: "text_encoders/clip_g.safetensors",
                    bytes: 1389382176,
                    sha: "ec310df2af79c318e24d20511b601a591ca8cd4f1fce1d8dff822a356bcdb1f4",
                },
                filename: "clip_g.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "Comfy-Org/stable-diffusion-3.5",
                revision: "934251d1e6168bcb45a069abc5bd5cdd5f8fea00",
                blob: Blob {
                    path: "text_encoders/t5xxl_fp16.safetensors",
                    bytes: 9787841024,
                    sha: "6e480b09fae049a72d2a8c5fbccb8d3e92febeb233bbe9dfe7256958a9167635",
                },
                filename: "t5xxl_fp16.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: true,
            cfg: 4.5,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/flux-3-image-klein-GGUF",
        revision: "57dfa91df2284f4985a4107c399d05d12e0f9b63",
        family: "FLUX",
        name: "FLUX.3 Image Klein",
        billions: 0.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "flux3-image-klein-Q2_K.gguf",
                    bytes: 2277604544,
                    sha: "c017e7385478008f3b9ea7cbd8ba3449096830cad67a917e133af2d2821e6da3",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "flux3-image-klein-Q3_K.gguf",
                    bytes: 2813385920,
                    sha: "bb80b0e181a06652bd3faba076e5a066e10768dd8401adab508a352a9cd9de30",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "flux3-image-klein-Q4_0.gguf",
                    bytes: 3514023104,
                    sha: "22d0b1fa05f5ef63fa68eebe801a680e0456cb786af28be5952e10fb5c9004b2",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "flux3-image-klein-Q4_K.gguf",
                    bytes: 3514023104,
                    sha: "19ddbfbed61da4bb16ebf169aaf48e9e5db43aba557be1ee537e9f00f586092e",
                },
            ),
            (
                "Q5_K",
                Blob {
                    path: "flux3-image-klein-Q5_K.gguf",
                    bytes: 4173446336,
                    sha: "b335058ee1940937d7a95e1cf0f02fcad9c4ecb7a7cb8fce1a411eb55eeb2192",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "flux3-image-klein-Q6_K.gguf",
                    bytes: 4874083520,
                    sha: "a1ba881f2940a58a3f6090d357516ee611bcc29215256bbf46731c0350b9e6d4",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux3-image-klein-Q8_0.gguf",
                    bytes: 6151716032,
                    sha: "8b71ffd749bcacbd50cc0acca4f2d31a044c94412743e1e780db99bf13f89752",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-4B-Instruct-GGUF",
                revision: "1cd86afb9a95c410a6038ab3b40d8b578c892266",
                blob: Blob {
                    path: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
                    bytes: 2497281664,
                    sha: "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
                },
                filename: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 16,
        },
    },
    Pin {
        repo: "leejet/flux-3-image-klein-base-GGUF",
        revision: "d4b505c40929b77695c1b629e6ae3689239d65b9",
        family: "FLUX",
        name: "FLUX.3 Image Klein Base",
        billions: 0.0,
        variants: &[
            (
                "Q2_K",
                Blob {
                    path: "flux3-image-klein-base-Q2_K.gguf",
                    bytes: 2257157152,
                    sha: "d3b01657957b0fec209bee9eb017be2bda8e2909bfd16c8f87e535faadb04299",
                },
            ),
            (
                "Q3_K",
                Blob {
                    path: "flux3-image-klein-base-Q3_K.gguf",
                    bytes: 2792938528,
                    sha: "42f2f61054e8f97633eff8e9d90b9a52e0c6cf57f4a5764880acddbe7f481ef2",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "flux3-image-klein-base-Q4_0.gguf",
                    bytes: 3493575712,
                    sha: "afc0392f2e4b7d1f3ee70c77eba9e93a0c771cc525d68b01cc560c382d1230a4",
                },
            ),
            (
                "Q4_K",
                Blob {
                    path: "flux3-image-klein-base-Q4_K.gguf",
                    bytes: 3493575712,
                    sha: "924ec5cf4b02ce612cbcf6722a031ef0ef63a765b21b5012e7df8c675b1bd404",
                },
            ),
            (
                "Q5_K",
                Blob {
                    path: "flux3-image-klein-base-Q5_K.gguf",
                    bytes: 4152998944,
                    sha: "e9a392a06c3875bbe7d231494d7cde793d36f597a6626e60f6e17075c113b262",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "flux3-image-klein-base-Q6_K.gguf",
                    bytes: 4853636128,
                    sha: "ac9c6b54196b6779b4b6d28e750a62b4fd1d21fd8e1bc9f8419d58befb99996c",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "flux3-image-klein-base-Q8_0.gguf",
                    bytes: 6131268640,
                    sha: "ab3b8faa5391478c2d6c74321745fd009858a325ca9b4fb2776c6401da11c270",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-4B-Instruct-GGUF",
                revision: "1cd86afb9a95c410a6038ab3b40d8b578c892266",
                blob: Blob {
                    path: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
                    bytes: 2497281664,
                    sha: "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
                },
                filename: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 3.5,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 20,
        },
    },
    Pin {
        repo: "Bedovyy/Anima-GGUF",
        revision: "51ddc6044dc6f2bd96979f00465284470ce5b6bc",
        family: "Anima",
        name: "Anima Preview 3 Base",
        billions: 0.0,
        variants: &[
            (
                "Q4_K_M",
                Blob {
                    path: "anima-preview3-base-Q4_K_M.gguf",
                    bytes: 1421648000,
                    sha: "31866c1b89984cf5c001866661639212da9e0dc576eb3ee3f758984ccf2806dc",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "anima-preview3-base-Q5_K_M.gguf",
                    bytes: 1592877184,
                    sha: "c58fcc4cf84ad34dab390e869a1691985b7f323376755a0a9b5e6a2812fbddab",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "anima-preview3-base-Q5_K_S.gguf",
                    bytes: 1499570304,
                    sha: "77fa548d6d2609939436ff2b4c801c14fe26307cb8f2af6de72f9dac88aef853",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "anima-preview3-base-Q6_K.gguf",
                    bytes: 1774808192,
                    sha: "f16f2baf597090fcddee462f71b8d4429d53690da23b2d8e0de8d4f825390b9d",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "anima-preview3-base-Q8_0.gguf",
                    bytes: 2276712576,
                    sha: "8ceef6a28e3fcf1bce5eff1d61858b69afcb709cc90f43c4d6d20bdf470d7546",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "circlestone-labs/Anima",
                revision: "1bb9a04f43992ebb2ad28bcdb79bf14fc6ddf101",
                blob: Blob {
                    path: "split_files/vae/qwen_image_vae.safetensors",
                    bytes: 253806246,
                    sha: "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f",
                },
                filename: "qwen_image_vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "circlestone-labs/Anima",
                revision: "1bb9a04f43992ebb2ad28bcdb79bf14fc6ddf101",
                blob: Blob {
                    path: "split_files/text_encoders/qwen_3_06b_base.safetensors",
                    bytes: 1192135096,
                    sha: "cd2a512003e2f9f3cd3c32a9c3573f820bb28c940f73c57b1ddaa983d9223eba",
                },
                filename: "qwen_3_06b_base.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 6.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "JusteLeo/Anima2-GGUF",
        revision: "e1b446c3dd4e233703df1b5a78b57bdf4e41dd85",
        family: "Anima",
        name: "Anima 2 Preview",
        billions: 0.0,
        variants: &[
            (
                "Q3_K_M",
                Blob {
                    path: "anima-preview2_q3_K_M.gguf",
                    bytes: 927878144,
                    sha: "65f39b671fcff2c18cc472f2ac2c2ac7ea961676ad68c6b3e3e12bfd7d602882",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "anima-preview2_q4_0.gguf",
                    bytes: 1203099008,
                    sha: "01fa891ab736802f1169425871d3a1f853eb394e6b5cf1d9d3719cefc0b77cb0",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "anima-preview2_q4_K_M.gguf",
                    bytes: 1203118464,
                    sha: "6874d807f47cdedef7f7040f869d02e869294cfcf50f90aec39db8e0395ea6ef",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "anima-preview2_q5_0.gguf",
                    bytes: 1462148864,
                    sha: "d902cebd0fc719fba604e71cfe7b613da16141e23797bd4cde91badb1dc24e87",
                },
            ),
            (
                "Q5_K",
                Blob {
                    path: "anima-preview2_q5_K.gguf",
                    bytes: 1462168320,
                    sha: "0ddffcc9d1b6f6860497fbaf20900c7018588aad1155eea3fc2346709396e42c",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "anima-preview2_q6_K.gguf",
                    bytes: 1737409248,
                    sha: "20f33a8fd396e89efc8bffac19b49ca21b81b68d22b170387c8b01c3a2f7076b",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "anima-preview2_q8_0.gguf",
                    bytes: 2239306368,
                    sha: "2d22b01153d66651eff1e24ebf14640d0efbd9b73f97cbd35a8fc1d46c2ade56",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "circlestone-labs/Anima",
                revision: "1bb9a04f43992ebb2ad28bcdb79bf14fc6ddf101",
                blob: Blob {
                    path: "split_files/vae/qwen_image_vae.safetensors",
                    bytes: 253806246,
                    sha: "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f",
                },
                filename: "qwen_image_vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "circlestone-labs/Anima",
                revision: "1bb9a04f43992ebb2ad28bcdb79bf14fc6ddf101",
                blob: Blob {
                    path: "split_files/text_encoders/qwen_3_06b_base.safetensors",
                    bytes: 1192135096,
                    sha: "cd2a512003e2f9f3cd3c32a9c3573f820bb28c940f73c57b1ddaa983d9223eba",
                },
                filename: "qwen_3_06b_base.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 6.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "unsloth/ERNIE-Image-Turbo-GGUF",
        revision: "a38270280633a5d318a9f51c18ef95eefb07c423",
        family: "ERNIE",
        name: "ERNIE Image Turbo",
        billions: 0.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "ernie-image-turbo-BF16.gguf",
                    bytes: 16067707584,
                    sha: "96c9d5ffae455b461fbce4b0d8dcdd348ca9d3613da6c81d8e2dc212d8322b6d",
                },
            ),
            (
                "F16",
                Blob {
                    path: "ernie-image-turbo-F16.gguf",
                    bytes: 16067707584,
                    sha: "6f81c8b1e11131ca80d8dc64f06d479f2e1457a37b11389c479b8385fb07d5ce",
                },
            ),
            (
                "Q2_K",
                Blob {
                    path: "ernie-image-turbo-Q2_K.gguf",
                    bytes: 3178545856,
                    sha: "c1b7ef8e7977972948b1cdbe79516d89ced4fc8c0acbedb16ecaa41008806bc3",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "ernie-image-turbo-Q3_K_M.gguf",
                    bytes: 3909632704,
                    sha: "3c1813fc1e0e904cc342e7b6791d0165e6dbb6aac30ad2924747b198bc435857",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "ernie-image-turbo-Q3_K_S.gguf",
                    bytes: 3834135232,
                    sha: "4e4d8b97c3a61794531a7db8a6a0f3eb9c3a8aa36369132faf9f832d052ff9ef",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "ernie-image-turbo-Q4_0.gguf",
                    bytes: 4762747584,
                    sha: "b348c3727bc9f105d74026f42c9015d37bec3c9921b86015de853912dd34cd76",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "ernie-image-turbo-Q4_1.gguf",
                    bytes: 5254267584,
                    sha: "f7646070625ccb82b8074329191e8f0d1d0eaee3d61a7efe5aa0a635a87946be",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "ernie-image-turbo-Q4_K_M.gguf",
                    bytes: 5019124416,
                    sha: "ed3e035b631da47b0469b314dcce0afc3618fc9386f1af3d3e28710181e21d93",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "ernie-image-turbo-Q4_K_S.gguf",
                    bytes: 4875993792,
                    sha: "7fdb708103c5b8de72bdf561f26dfb29b0e73e47c6655fb17a19d2b6a6505b10",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "ernie-image-turbo-Q5_0.gguf",
                    bytes: 5745787584,
                    sha: "9e22ca4c4abbafd824e1d9a09340dc6cb86bcb413894cca64e00dae2d347c299",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "ernie-image-turbo-Q5_1.gguf",
                    bytes: 6237307584,
                    sha: "47fca5b59419520b8622f5157d6a03f6cbb33513106c84663e2a263526219ddb",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "ernie-image-turbo-Q5_K_M.gguf",
                    bytes: 5932958400,
                    sha: "f67db36139bd44bf6fb6d1f13366d6d7e8a0527f24c2bb9320aea8f22e1f2c37",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "ernie-image-turbo-Q5_K_S.gguf",
                    bytes: 5861655232,
                    sha: "5c3c7565dff08aa197d243c290de20d8c526a18f772ed0e4ef2ee674eee6857e",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "ernie-image-turbo-Q6_K.gguf",
                    bytes: 6790267584,
                    sha: "ce2986e3ae22296efce52514bc01401138742bc3594ab16ad269a3b4d92ab4f7",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "ernie-image-turbo-Q8_0.gguf",
                    bytes: 8694907584,
                    sha: "c90af9c9a2cf6f7d0404c3fb17e84391c59b240362284f702168f8d71cfeba5d",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/ERNIE-Image",
                revision: "50509a88bc4fb9e89583a98605f4c81dc221eb8c",
                blob: Blob {
                    path: "vae/flux2-vae.safetensors",
                    bytes: 336213556,
                    sha: "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Ministral-3-3B-Instruct-2512-GGUF",
                revision: "7564922f37fa5bbb62b87f09a55c12f1f91d7a6a",
                blob: Blob {
                    path: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf",
                    bytes: 2146497824,
                    sha: "fd46fc371ff0509bfa8657ac956b7de8534d7d9baaa4947975c0648c3aa397f4",
                },
                filename: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 1.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 8,
        },
    },
    Pin {
        repo: "unsloth/ERNIE-Image-GGUF",
        revision: "7b6dfaae7389b463d7fb4669e33c560d36ad108c",
        family: "ERNIE",
        name: "ERNIE Image Base",
        billions: 0.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "ernie-image-BF16.gguf",
                    bytes: 16067707584,
                    sha: "fc26aafe150f99bfd402a57d8ae435af899a2e02d53ddca96dd1aa3ef3e805a7",
                },
            ),
            (
                "F16",
                Blob {
                    path: "ernie-image-F16.gguf",
                    bytes: 16067707584,
                    sha: "54805974c1fc9414e0befc9841f7fe2fecfbd10af8555d38e657a82981401f35",
                },
            ),
            (
                "Q2_K",
                Blob {
                    path: "ernie-image-Q2_K.gguf",
                    bytes: 3178545856,
                    sha: "37a333da46638f863bc532b76336d070df5550fbf8dcd0f6dc04f7963b10ec99",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "ernie-image-Q3_K_M.gguf",
                    bytes: 3909632704,
                    sha: "e3db3088eb5645d9c65f5f8e7e5672c3a262905ce72e6f9fa6f2d2819cc7e832",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "ernie-image-Q3_K_S.gguf",
                    bytes: 3834135232,
                    sha: "3817fceb18a40a7c7d7737ef1db333c661587aca8efa102b506e0dcd5b84978d",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "ernie-image-Q4_0.gguf",
                    bytes: 4762747584,
                    sha: "21e6fe7afb846694c2f6d78d7c9f3c1b5023296ead30201bd8df548efdc61af0",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "ernie-image-Q4_1.gguf",
                    bytes: 5254267584,
                    sha: "b1b0b34711931f314db74690e54b229db92920fe82c7ea07d28b3fd8145a4e0c",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "ernie-image-Q4_K_M.gguf",
                    bytes: 5019124416,
                    sha: "ed43d36ab45df0ef24e55d88e72bea241d0d54e4006ce0442386aba071b04c2a",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "ernie-image-Q4_K_S.gguf",
                    bytes: 4875993792,
                    sha: "5694ca9af0c47415ae9f1e6c1e44958d15bb20263e8f05a4fea1a391c6166a0a",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "ernie-image-Q5_0.gguf",
                    bytes: 5745787584,
                    sha: "7eea48a1e45b6e344b536e19109a8d0e274f85bd2185df87ade391e721e72d73",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "ernie-image-Q5_1.gguf",
                    bytes: 6237307584,
                    sha: "11aba95e4112fc2cfe3e3e28d7869af3d674340138947e5c2da361e0672fbb5c",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "ernie-image-Q5_K_M.gguf",
                    bytes: 5932958400,
                    sha: "3fa81e3625fb452dc684a3d4230f083803214cb17cad679a557f815b7eb1d258",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "ernie-image-Q5_K_S.gguf",
                    bytes: 5861655232,
                    sha: "948a832a5535ac01a24d064fed45cead5c09a69b9dfc1f0a7d661c8539dff8c1",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "ernie-image-Q6_K.gguf",
                    bytes: 6790267584,
                    sha: "2cff7f10b2752b41b3e838900085ace7cef81bf2ed00f48a5ace468b69156ace",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "ernie-image-Q8_0.gguf",
                    bytes: 8694907584,
                    sha: "dc6ed503a2b66e01a86edbda7c557141a95ad4c262a5ee6cad90c41559e0a499",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/ERNIE-Image",
                revision: "50509a88bc4fb9e89583a98605f4c81dc221eb8c",
                blob: Blob {
                    path: "vae/flux2-vae.safetensors",
                    bytes: 336213556,
                    sha: "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "unsloth/Ministral-3-3B-Instruct-2512-GGUF",
                revision: "7564922f37fa5bbb62b87f09a55c12f1f91d7a6a",
                blob: Blob {
                    path: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf",
                    bytes: 2146497824,
                    sha: "fd46fc371ff0509bfa8657ac956b7de8534d7d9baaa4947975c0648c3aa397f4",
                },
                filename: "Ministral-3-3B-Instruct-2512-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 5.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/Ovis-Image-7B-GGUF",
        revision: "0e0e56e1d63bf3c57282cf11846211e683f68871",
        family: "Ovis",
        name: "Ovis Image 7B",
        billions: 7.0,
        variants: &[
            (
                "Q4_0",
                Blob {
                    path: "ovis_image-Q4_0.gguf",
                    bytes: 4200182496,
                    sha: "59832ca60a34671579fdc95b48dd772c6014b793b497b4bdadf1f3017d1a0125",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "ovis_image-Q8_0.gguf",
                    bytes: 7866528480,
                    sha: "df9eb46ba49c392c6acd2b5762d11b508506a8f378ea8c231d3aec65a8b9c678",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Comfy-Org/Ovis-Image",
                revision: "b7d0cb855e82448c28936c9907a143bf319c80a0",
                blob: Blob {
                    path: "split_files/text_encoders/ovis_2.5.safetensors",
                    bytes: 5140950080,
                    sha: "f453ee5e7a25cb23cf2adf7aae3e5b405f22097cb67f2cfcca029688cb3f740d",
                },
                filename: "ovis_2.5.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 5.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "vantagewithai/LongCat-Image-GGUF",
        revision: "22f38d64150ed3a99454e5e3a3bbfcf639969b05",
        family: "LongCat",
        name: "LongCat Image",
        billions: 0.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "comfy/LongCat-Image-BF16.gguf",
                    bytes: 12544618720,
                    sha: "8608583d5f55f5ae34f02f429f0ae6c81239673613c13823faa0ac0e2cb93840",
                },
            ),
            (
                "Q3_K_M",
                Blob {
                    path: "comfy/LongCat-Image-Q3_K_M.gguf",
                    bytes: 2839064800,
                    sha: "4b3370aa67eb4007c6045e73279c35711a2e49ba0624d121442f864a176ac385",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "comfy/LongCat-Image-Q3_K_S.gguf",
                    bytes: 2763862240,
                    sha: "8cd5837546d4c1640186363ff7a0486a9a342df15ccdf57ec175a61e4cb9856d",
                },
            ),
            (
                "Q4_0",
                Blob {
                    path: "comfy/LongCat-Image-Q4_0.gguf",
                    bytes: 3591090400,
                    sha: "d494513ea95e82fb7069cdb914738f22dfc940fc770000fbbc8ad0a7a445f601",
                },
            ),
            (
                "Q4_1",
                Blob {
                    path: "comfy/LongCat-Image-Q4_1.gguf",
                    bytes: 3980374240,
                    sha: "6b25e7b2d7d417bf83b61cd3a55cc454e0ad974fc2d153b1bf251ea1e1c62719",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "comfy/LongCat-Image-Q4_K_M.gguf",
                    bytes: 3661869280,
                    sha: "8231f4f177bcb5422cd76028ce740183eda5541fc1b09f5aa6e95bd4fba6992c",
                },
            ),
            (
                "Q4_K_S",
                Blob {
                    path: "comfy/LongCat-Image-Q4_K_S.gguf",
                    bytes: 3591090400,
                    sha: "35c0293712df50e8080fe3de92acffdca622f8682eb8ddacbeb3467ffefa07f2",
                },
            ),
            (
                "Q5_0",
                Blob {
                    path: "comfy/LongCat-Image-Q5_0.gguf",
                    bytes: 4369658080,
                    sha: "475af5ced60cb3992843a282d7cb0153a427d689581615fe19bb9e75bde1144f",
                },
            ),
            (
                "Q5_1",
                Blob {
                    path: "comfy/LongCat-Image-Q5_1.gguf",
                    bytes: 4758941920,
                    sha: "a4d7310ce186b66d8b6e5e6f93897a2132c4d9f5be93ba07d5835c5cf431766f",
                },
            ),
            (
                "Q5_K_M",
                Blob {
                    path: "comfy/LongCat-Image-Q5_K_M.gguf",
                    bytes: 4444860640,
                    sha: "e155d71d800f847e1020440457068738fc7db28cfc643b52e8616a6abec43c0e",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "comfy/LongCat-Image-Q5_K_S.gguf",
                    bytes: 4369658080,
                    sha: "7cc67bf0f7b4d68e8d70bbf727f57b4240fc0d4b8ea097e514d259d412b4fd59",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "comfy/LongCat-Image-Q6_K.gguf",
                    bytes: 5196886240,
                    sha: "e33b49a0e822d2cd84b1889376cef78a8adcbab568b8ee7d53e19607ccc7b5fb",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "comfy/LongCat-Image-Q8_0.gguf",
                    bytes: 6705361120,
                    sha: "e45928b01712af742ccec57ac515d54c97ba276e6f86b825022e866ae4f329a5",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Comfy-Org/Qwen-Image",
                revision: "1f12b17be14c89b026c51a91d67c32f84bb047bc",
                blob: Blob {
                    path: "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors",
                    bytes: 9384670680,
                    sha: "cb5636d852a0ea6a9075ab1bef496c0db7aef13c02350571e388aea959c5c0b4",
                },
                filename: "qwen_2.5_vl_7b_fp8_scaled.safetensors",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 5.0,
            flow_shift: 3.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "leejet/Ideogram-4.6-dev-GGUF",
        revision: "b04f25e3dbe125cfbcd83d4eeea372eef9ebd70b",
        family: "Ideogram",
        name: "Ideogram 4.6 Dev",
        billions: 0.0,
        variants: &[
            (
                "Q4_K_M",
                Blob {
                    path: "ideogram_4.6-Q4_K_M.gguf",
                    bytes: 5808999520,
                    sha: "9eab2ae11245f83db74bae76af1a6fae24d68f5de6fdcfb90ff8bd84a4323f0e",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "ideogram_4.6-Q8_0.gguf",
                    bytes: 10140666976,
                    sha: "84dd83b70bbec8537c59dfc98017f4137f75344d1d36ee6898023182319e6c24",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Flux-2-Klein-4B",
                revision: "5b3abca5c0dc1ecd4eaf3340868d09063fc1c965",
                blob: Blob {
                    path: "split_files/vae/flux2-vae.safetensors",
                    bytes: 336211292,
                    sha: "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3",
                },
                filename: "flux2-vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-8B-Instruct-GGUF",
                revision: "f982a07559d4a2f6c8744d840bf6fccab30eea96",
                blob: Blob {
                    path: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
                    bytes: 5027784800,
                    sha: "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
                },
                filename: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "realrebelai/KREA-2_GGUFs",
        revision: "9721c3ec932c43dff6dbb5793a816d9ad105277f",
        family: "Krea",
        name: "Krea 2 Turbo",
        billions: 0.0,
        variants: &[
            (
                "Q3_K_M",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q3_K_M.gguf",
                    bytes: 5514578016,
                    sha: "9a8917ac175e0287d86f43da7d520ee0efe4a24f5250d9cd7ae0b0abf4ef5f62",
                },
            ),
            (
                "Q3_K_S",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q3_K_S.gguf",
                    bytes: 5514578016,
                    sha: "550d6321da806a4478ff9dd4b4040d44f48de639cd20eb3bf29a9b54abccd036",
                },
            ),
            (
                "Q4_K_M",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q4_K_M.gguf",
                    bytes: 7216993376,
                    sha: "273a98be1afe317bc7228403b6434647eaf866cebe6aff1980c401b950473807",
                },
            ),
            (
                "Q5_K_S",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q5_K_S.gguf",
                    bytes: 8819266656,
                    sha: "2d9a6bfb1b9ef512b040af72b59ce8c4a564f834a083747f3a6e7d3781e8b6dd",
                },
            ),
            (
                "Q6_K",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q6_K.gguf",
                    bytes: 10521682016,
                    sha: "d95c232c7835d5fc2b35b8f0ddef0606cc59e0162754ef7e4047327f64ca67a9",
                },
            ),
            (
                "Q8_0",
                Blob {
                    path: "TURBO/Krea-2-Turbo-Q8_0.gguf",
                    bytes: 13625717856,
                    sha: "b98b339068e1e26a9bd01f987d9dcae3f4a4913b8c0d571f5ddb068194e8e500",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Wan-2.1",
                revision: "ddc3310a3aea914622253a6ef0f14b114ef62f3d",
                blob: Blob {
                    path: "split_files/vae/wan_2.1_vae.safetensors",
                    bytes: 253815318,
                    sha: "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b",
                },
                filename: "wan_2.1_vae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-4B-Instruct-GGUF",
                revision: "1cd86afb9a95c410a6038ab3b40d8b578c892266",
                blob: Blob {
                    path: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
                    bytes: 2497281664,
                    sha: "66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a",
                },
                filename: "Qwen3VL-4B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: true,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "Comfy-Org/Boogu-Image",
        revision: "8606e7df2f5389282617b8b534db290e1f5d7811",
        family: "Boogu",
        name: "Boogu Image Base",
        billions: 0.0,
        variants: &[
            (
                "BF16",
                Blob {
                    path: "diffusion_models/boogu_image_base_bf16.safetensors",
                    bytes: 20585228872,
                    sha: "d7db0185063a1a7b1a26c01678fbb08c3484baf959a476707e08fe47a522b45d",
                },
            ),
            (
                "FP8_SCALED",
                Blob {
                    path: "diffusion_models/boogu_image_base_fp8_scaled.safetensors",
                    bytes: 10313835784,
                    sha: "8171b1b591e294ee2898572145e65789bb51d4fbda826ad75f9d1590b43900fe",
                },
            ),
        ],
        companions: &[
            Companion {
                role: "vae",
                repo: "Comfy-Org/Z-Image-Turbo",
                revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
                blob: Blob {
                    path: "split_files/vae/ae.safetensors",
                    bytes: 335304388,
                    sha: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38",
                },
                filename: "ae.safetensors",
            },
            Companion {
                role: "llm",
                repo: "Qwen/Qwen3-VL-8B-Instruct-GGUF",
                revision: "f982a07559d4a2f6c8744d840bf6fccab30eea96",
                blob: Blob {
                    path: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
                    bytes: 5027784800,
                    sha: "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
                },
                filename: "Qwen3VL-8B-Instruct-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 0.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "MiniT2I/MiniT2I",
        revision: "5b4da2870d1554992670d1005567e9d55b1b37bb",
        family: "MiniT2I",
        name: "MiniT2I B16",
        billions: 0.0,
        variants: &[(
            "WEIGHTS",
            Blob {
                path: "minit2i-b-16/transformer/diffusion_pytorch_model.safetensors",
                bytes: 1032534472,
                sha: "5114de36379acd45f810001d9da82d48f96559ce4428cde7a79b1e724983ced1",
            },
        )],
        companions: &[Companion {
            role: "t5xxl",
            repo: "google/flan-t5-large",
            revision: "0613663d0d48ea86ba8cb3d7a44f0f65dc596a2a",
            blob: Blob {
                path: "model.safetensors",
                bytes: 3132668804,
                sha: "a9dd06ce490f139af36e9eb77dd3758b4fd07a08a73d5a1abe5ff2591e2d388e",
            },
            filename: "flan-t5-large.safetensors",
        }],
        recipe: Recipe {
            checkpoint: false,
            cfg: 6.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 100,
        },
    },
    Pin {
        repo: "zhen-nan/L2P",
        revision: "df14648875b75b880a639ba715e9b3ea2aaf2b4f",
        family: "Z-Image",
        name: "Z-Image L2P 1K",
        billions: 0.0,
        variants: &[(
            "WEIGHTS",
            Blob {
                path: "model-1k-merge.safetensors",
                bytes: 19569401798,
                sha: "e785acf53a336bb2c10640a640116fd0bb770ffc7e84d2440b8ad6e7b420c666",
            },
        )],
        companions: &[Companion {
            role: "llm",
            repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
            revision: "a06e946bb6b655725eafa393f4a9745d460374c9",
            blob: Blob {
                path: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
                bytes: 2497281120,
                sha: "3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597",
            },
            filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
        }],
        recipe: Recipe {
            checkpoint: false,
            cfg: 2.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 30,
        },
    },
    Pin {
        repo: "Solictous/HiDream-O1-Image-GGUF",
        revision: "290675e174cfc383d0f8527463d57cec9323c893",
        family: "HiDream",
        name: "HiDream O1 Image Full",
        billions: 0.0,
        variants: &[(
            "Q5_0_AKV",
            Blob {
                path: "hidream_o1_image_q5_0_akv.gguf",
                bytes: 6980825216,
                sha: "e3f5123d7d24538e74723bcfc7b5788568c58d0fb8dd595a92c1802e96a1b0dd",
            },
        )],
        companions: &[],
        recipe: Recipe {
            checkpoint: true,
            cfg: 5.0,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 50,
        },
    },
    Pin {
        repo: "PixArt-alpha/PixArt-Sigma-XL-2-1024-MS",
        revision: "e102b3591cc82e97071b8b4cb90d834d0c487207",
        family: "PixArt",
        name: "PixArt Sigma XL-2",
        billions: 0.0,
        variants: &[(
            "WEIGHTS",
            Blob {
                path: "transformer/diffusion_pytorch_model.safetensors",
                bytes: 2443492488,
                sha: "2fa4dee9229c02b03163f57bdb8e80c7a5ee364b7161796abe9c05e8dd13f239",
            },
        )],
        companions: &[
            Companion {
                role: "vae",
                repo: "PixArt-alpha/PixArt-Sigma-XL-2-1024-MS",
                revision: "e102b3591cc82e97071b8b4cb90d834d0c487207",
                blob: Blob {
                    path: "vae/diffusion_pytorch_model.safetensors",
                    bytes: 334643238,
                    sha: "1b909373b28f2137098b0fd9dbc6f97f8410854f31f84ddc9fa04b077b0ace2c",
                },
                filename: "pixart-sigma-vae.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "city96/t5-v1_1-xxl-encoder-gguf",
                revision: "005a6ea51a7d0b84d677b3e633bb52a8c85a83d9",
                blob: Blob {
                    path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
                    bytes: 2896123072,
                    sha: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4",
                },
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 4.5,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
    Pin {
        repo: "PixArt-alpha/PixArt-XL-2-1024-MS",
        revision: "b89adadeccd9ead2adcb9fa2825d3fabec48d404",
        family: "PixArt",
        name: "PixArt Alpha XL-2",
        billions: 0.0,
        variants: &[(
            "WEIGHTS",
            Blob {
                path: "transformer/diffusion_pytorch_model.safetensors",
                bytes: 2447431856,
                sha: "809a92d52a4a228f381a4b4f4b76051294b73285fb0cbb02f0ad24f9372217a8",
            },
        )],
        companions: &[
            Companion {
                role: "vae",
                repo: "PixArt-alpha/PixArt-XL-2-1024-MS",
                revision: "b89adadeccd9ead2adcb9fa2825d3fabec48d404",
                blob: Blob {
                    path: "vae/diffusion_pytorch_model.safetensors",
                    bytes: 334643268,
                    sha: "703abdcd7c389316b5128faa9b750a530ea1680b453170b27afebac5e4db30c4",
                },
                filename: "pixart-alpha-vae.safetensors",
            },
            Companion {
                role: "t5xxl",
                repo: "city96/t5-v1_1-xxl-encoder-gguf",
                revision: "005a6ea51a7d0b84d677b3e633bb52a8c85a83d9",
                blob: Blob {
                    path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
                    bytes: 2896123072,
                    sha: "6be2b0b7e2de7cf2919340c88cb802a103a997ce46c53131cec91958c1db1af4",
                },
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf",
            },
        ],
        recipe: Recipe {
            checkpoint: false,
            cfg: 4.5,
            flow_shift: 0.0,
            fast: false,
            default_size: 1024,
            preferred_steps: 0,
        },
    },
];
