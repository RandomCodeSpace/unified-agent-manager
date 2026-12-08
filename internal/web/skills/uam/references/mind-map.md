# Mind map runs (`uam_mindmap`)

Only a Thread in the Mind map Project has `uam_mindmap`. The owner starts
such a Thread to run their mind map: uam reads the prompts they typed in
their other Threads, masks secrets, and hands them to you in batch files.
Subagents cannot call it.

- `next {}` starts or continues the run. It returns `run_id`, `batches`
  (each with `file` and `output_file`, paths in your working folder), `done`,
  `message` and a `guide`. Follow the guide.
- `apply {run_id}` applies the output files you wrote for that run. Call it
  after every `next` that is not `done`, also when `batches` is empty. When
  it returns `done`, reply with its `message` and stop.

Rules:

- Do the extraction yourself, on your own model. Do not hand batches to
  subagents: the owner chose this Thread's model for the job.
- Write only the output files. Change no other file.
- Batch files hold the owner's prompts. Never quote or summarize them in a
  reply.
- When `done` is true, reply with `message` and stop.
