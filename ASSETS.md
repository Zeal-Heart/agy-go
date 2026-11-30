# 品牌、吉祥物与第三方素材声明 (ASSETS)

**AGY Go** 是基于开源项目 [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go) 适配的 **Antigravity CLI 移动端/手机端版本**，全部源码与本仓库随附的原创美术素材均以 **AGPL-3.0**（见 [LICENSE](LICENSE)）发布。

## 原创替换与合规清理

根据原上游仓库 [ccch1mneyyy/dsh-Go](https://github.com/ccch1mneyyy/dsh-Go) 的 `ASSETS.md` 授权要求，本衍生版本已**完全移除**原项目非 AGPL-3.0 授权的品牌图形、吉祥物、网站素材与展示图（包括 `docs/assets/` 原图、`app/assets/brand/` 原图、`app/assets/pets/deepy-whale/`、`pink-fish/`、`whale-girl/`、`app/tool/pet_src/`、`app/assets/whale/`、`app/tool/whale_src/`、`app/assets/star/star_whale.webp`、`site/home/dist/assets/` 及相关图标 PNG），并替换为由纯标准库脚本 [tooling/generate_agy_assets.py](tooling/generate_agy_assets.py) 确定性生成的原创 **AGY Go** 素材（均按 `AGPL-3.0-or-later` 随仓库开源）：

| 素材 | 位置 | 说明与许可 |
|---|---|---|
| AGY Go 品牌棱镜标识 | `app/assets/brand/`、`app/lib/ui/shell/brand_glyph.g.dart`、`docs/assets/agy-go-banner.svg` | 原创反重力轨道棱镜矢量图形，由 `app/tool/make_brand_mark.py` 编译；AGPL-3.0-or-later |
| Android / OHOS / Web 启动图标 | `app/android/app/src/main/res/mipmap-*/ic_launcher*.png`、`drawable/ic_launcher_monochrome.xml`、`app/ohos/**/media/*.png`、`site/share/` | 原创四主题图标（Mist / Night / Frost / Ink）；AGPL-3.0-or-later |
| 星轨机器人（Orbit Bot）像素桌宠 | `app/assets/pets/orbit-bot/`（`pack.json` + 32×32 @2× 精灵图） | 原创像素机器人桌宠包（Schema v1）；AGPL-3.0-or-later |
| Orbit Pulse 动态加载指示 | `app/assets/whale/`（`whale.json` + `whale_1..4.png`） | 原创白色透明度遮罩帧序列；AGPL-3.0-or-later |
| 求 Star 弹窗徽章 | `app/assets/star/star_orbit.png` | 576×576 原创轨道徽章；AGPL-3.0-or-later |

> 免责声明：AGY Go 为社区适配的第三方开源客户端，与 Google LLC 或 Antigravity 官方无任何从属或背书关系。

## 端上语音模型（保留上游开源依赖声明）

语音通话的判停模型保留于 `app/android/app/src/main/assets/speech/`，按各自开源许可证使用（可通过 `python3 app/tool/fetch_speech_models.py` 校验）：

| 文件 / 版本 | 固定来源 | SHA256 | 许可 |
|---|---|---|---|
| `silero_vad.onnx` / Silero VAD v6.2 | [snakers4/silero-vad, be95df9](https://raw.githubusercontent.com/snakers4/silero-vad/be95df9152c0d7618fa1edfeb296fc3dae32376f/src/silero_vad/data/silero_vad.onnx) | `1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3` | MIT；`silero-LICENSE.txt` |
| `smart-turn-v3.2-cpu.onnx` / smart-turn v3.2 int8 | [pipecat-ai/smart-turn-v3, f766f81](https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx) | `2bb026316b14a660486a71533cd3fbab8c2fd0314dc9af7be49f8cca967e4f` | BSD-2-Clause；`smart-turn-LICENSE.txt` |

其余第三方依赖详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
