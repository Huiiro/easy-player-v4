# Auto Mix 评估器

## 拖放试听

```sh
npm run auto-mix:listen
```

在独立窗口拖入两首音频，也可以分别在「上一首」和「下一首」的位置选择文件。确认顺序后点「生成试听」。候选列表可以切换试听，旁边的「原样无缝接续」可用于对比。WAV 输出保存在 `build/mix-previews`，窗口内有打开输出目录的按钮。

「图表与评分」展示当前候选 WAV 的双声道波形和时频谱，标出重叠段和交接点。点击图表可以定位试听。评分表列出每项风险、实际扣分和对应上限。

「原生对照」可试听播放器的 Auto Mix。已安装人声分轨组件时，「人声分轨对照」默认使用播放器的自动选点，也可选择「固定原版切入点」比较两版在相同位置和重叠时长下的听感。「对照片段」下拉框可以选择任意其他已生成方案。原生对照在模拟输出设备上捕获播放器实际渲染的 PCM。所有片段共用交接段 RMS、最长近静音、采样峰值和峰值保护的实测。规划器生成的候选另有预测评分。

生成试听需要下文的 FFmpeg、FFprobe 和原生 `auto_mix_test`。

## 命令行评估

评估器接受按播放顺序排列的两首本地曲目，对比曲目级特征和过渡处的局部特征，给出候选排序及选择原因。这个程序独立运行，评分是待用实际曲目校准的启发式。

```sh
npm run auto-mix:evaluate -- "旧歌.flac" "新歌.flac"
npm run auto-mix:evaluate -- "旧歌.flac" "新歌.flac" --library "player.db" --preview-dir build/mix-previews
npm run auto-mix:evaluate -- "旧歌.flac" "新歌.flac" --max-overlap 3 --json
npm run auto-mix:evaluate -- "旧歌.flac" "新歌.flac" --compare-vocals --fixed-vocal-timing --preview-dir build/mix-previews
```

- 分析需要 FFmpeg 和 FFprobe。程序会尝试项目内工具及 PATH，可通过 `EASY_PLAYER_MIX_FFMPEG` 和 `EASY_PLAYER_MIX_FFPROBE` 指定。
- `--library` 用只读 SQLite 连接读取曲库，要求支持 `node:sqlite` 的 Node。它按路径及文件版本复用推荐特征和手动 BPM 校正。未命中时，使用推荐核心从文件取样计算特征。
- `--preview-dir` 为候选分别导出 48 kHz 立体声 WAV，包括原样无缝基线。每个文件包含过渡前后各最多约 3 秒，报告列出输出峰值保护的介入帧数。需要构建原生 `auto_mix_test`，也可用 `--engine` 指定可执行文件。
- `--compare-original` 追加原生 Auto Mix 试听。使用 `--compare-vocals` 可同时追加本地人声分轨版，搭配 `--fixed-vocal-timing` 可按原版的切入点和重叠时长试听。分轨会复用播放器的安装组件，在 `build/mix-stem-cache` 缓存评估所需的人声 WAV。原生试听沿用上一首的原生 PCM 采样率和声道数。
- `--vocals` 接收可选的绝对曲目时间段，例如 `{"outgoing":[{"start":154.3,"end":157.1,"confidence":0.9}],"incoming":[]}`。缺少某一方的时间线时，人声冲突显示为未知。空数组表示这边已知没有人声。

默认取各 16 秒的尾奏和前奏。候选包括原样无缝、保尾、平滑淡化、低频释放版本、对拍和短过渡。对拍需要两边局部相位可靠、在重叠内预估漂移很小。候选使用短窗能量、重叠起音、和声、低频和可用的人声信息评分。所有候选都评估交接附近持续低于局部参考响度的时间与深度。分数是同一对曲目内的相对参考，接近时倾向处理更少的方案。

规划器输出时间位置和采样后的增益曲线，原生预览从原始音频解码并渲染。自动播放使用的是播放器现有的 Auto Mix。开发阶段可通过 `--json` 查看各候选的风险与增益数据。

```sh
node scripts/tests/audio/test-auto-mix-evaluator.mjs
cmake --build build/native-tests --config Release --target auto_mix_test
```
