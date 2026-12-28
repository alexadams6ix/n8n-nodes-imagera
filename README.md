# n8n-nodes-imagera

Make images, videos, voices, music and 3D models inside an [n8n](https://n8n.io) workflow. One node and one API key for about 400 models, among them Seedream, HappyWan, Seedance, Kling, Nano Banana, GPT Image and ElevenLabs.

The team of [Imagera](https://imagera.ai) builds and maintains this node. It runs on the [Imagera API](https://platform.imagera.ai). Runs are paid from a prepaid balance.

## Install

In n8n open **Settings > Community nodes**, choose **Install** and enter `n8n-nodes-imagera`. n8n explains the steps in its [guide for community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

## Credentials

1. Create a key at [platform.imagera.ai/keys](https://platform.imagera.ai/keys). With a test key every run answers with a sample file and costs nothing, so you can build the whole workflow first.
2. In n8n add the credential **Imagera API** and paste the key.

For real runs create a live key and add a balance at [platform.imagera.ai/billing](https://platform.imagera.ai/billing).

## Operations

| Resource | Operation | What it does |
|---|---|---|
| Image, Video, Audio, 3D Model | Generate | Runs the model you choose, waits for it and returns the addresses of the files |
| Image, Video, Audio, 3D Model | Get Price | Returns the price in dollars and runs nothing. `held_usd`, where it is in the answer, is the most you pay: a backup server can cost more |
| File | Upload | Turns a file from n8n into a link that every model can read (live key only) |
| Run | Get | Returns the state of a run and, once it is finished, its files |
| Run | Cancel | Cancels a run that is still in the queue |

<img src="https://raw.githubusercontent.com/alexadams6ix/n8n-nodes-imagera/main/docs/node.png" width="420" alt="The Imagera node in n8n: resource Image, model Seedream 5.5, with its prompt, aspect ratio and size">

Choose a model and its own settings appear: the picture size of Seedream, the length of a HappyWan video, the voice of ElevenLabs. Required settings are shown at once. The others are under **Add setting**.

## Example: a product photo becomes a video

1. **Read/Write Files**, **Google Drive** or a form gives you the photo as binary data.
2. **Imagera**, File > Upload. The item now has a `url`.
3. **Imagera**, Video > Generate, model *HappyWan Image to Video*. Put `{{ $json.url }}` into the image setting and describe the movement in the prompt.
4. Switch on **Download Files** in the options, and the next node gets the finished MP4.

[`examples/picture-then-video.json`](examples/picture-then-video.json) makes the picture as well. Import it with **Import from file**.

## Good to know

- **A repeated node is not charged twice.** With n8n's "Retry On Fail", or after a lost connection, the API returns the run that is already there. Only a run that failed is started again.
- **Keep what you need.** Videos are removed from your Imagera library after 7 to 90 days, depending on your plan. Use **Download Files** and save them in your own storage.
- **Many items:** the node works through them one after the other. To run them side by side, switch off **Wait for Result**, add a **Wait** node and fetch the files with Run > Get.
- **Timeout:** after 20 minutes the node stops waiting and tells you the request ID. The run goes on, and Run > Get brings the result.
- **AI agents:** the node can be used as a tool of n8n's AI Agent.

## Compatibility

Every change is tested by running a workflow in n8n 2.50. The node has no dependencies.

## Links

- [All models with prices](https://platform.imagera.ai/models)
- [API documentation](https://platform.imagera.ai/docs)
- [Imagera](https://imagera.ai), the studio in the browser
- [Report a problem](https://github.com/alexadams6ix/n8n-nodes-imagera/issues)

## License

[MIT](LICENSE.md)
