import { useEffect, useState } from 'react'

let visionPromise
async function loadVision() {
  const url = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs'
  visionPromise ||= import(/* @vite-ignore */ url).catch(error => { visionPromise = null; throw error })
  return visionPromise
}
// Pure compositing helper: a confidence mask controls how much sharp foreground
// is drawn over the blurred camera frame. Raw camera frames never leave the device.
export function maskPixels(confidence) {
  const pixels = new Uint8ClampedArray(confidence.length * 4)
  for (let i = 0; i < confidence.length; i++) {
    pixels[i*4] = 255; pixels[i*4+1] = 255; pixels[i*4+2] = 255
    pixels[i*4+3] = Math.round(Math.max(0,Math.min(1,(confidence[i]-0.25)/0.5))*255)
  }
  return pixels
}
export default function useBackgroundBlur(stream, enabled) {
  const [result, setResult] = useState({source:null,stream:null,loading:false,error:''})
  useEffect(() => {
    if (!enabled || !stream) return
    let active = true, timer, segmenter, output
    const video = document.createElement('video')
    video.muted = true; video.playsInline = true; video.srcObject = stream
    const initialize = async () => {
      try {
        const canvas = document.createElement('canvas')
        if (!canvas.captureStream || typeof WebAssembly === 'undefined') throw new Error('Background blur is unavailable in this browser.')
        const context = canvas.getContext('2d')
        if (!context || !('filter' in context)) throw new Error('Background blur is unavailable in this browser.')
        if (active) setResult({source:stream,stream:null,loading:true,error:''})
        const vision = await loadVision()
        if (!active) return
        const files = await vision.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/wasm')
        if (!active) return
        segmenter = await vision.ImageSegmenter.createFromOptions(files, {
          baseOptions:{modelAssetPath:'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite',delegate:'CPU'},
          runningMode:'VIDEO',outputConfidenceMasks:true,outputCategoryMask:false,
        })
        if (!active) { segmenter.close(); return }
        await video.play()
        if (!active) return
        canvas.width = 640; canvas.height = Math.max(200,Math.round(640 * (video.videoHeight || 360)/(video.videoWidth || 640)))
        const mask = document.createElement('canvas'), foreground = document.createElement('canvas')
        foreground.width = canvas.width; foreground.height = canvas.height
        const fg = foreground.getContext('2d'), maskContext = mask.getContext('2d')
        function draw() {
          if (!active) return
          try {
            if (video.readyState < 2 || stream.getVideoTracks()[0]?.readyState !== 'live') { timer = setTimeout(draw,100); return }
            segmenter.segmentForVideo(video,performance.now(),segmentation => {
              // The single-channel selfie model's confidence mask is the person.
              const person = segmentation.confidenceMasks?.[0]
              if (!person) throw new Error('No segmentation mask available.')
              mask.width = person.width; mask.height = person.height
              maskContext.putImageData(new ImageData(maskPixels(person.getAsFloat32Array()),person.width,person.height),0,0)
              context.save(); context.clearRect(0,0,canvas.width,canvas.height)
              context.filter = 'blur(14px)'; context.drawImage(video,-20,-20,canvas.width+40,canvas.height+40); context.restore()
              fg.clearRect(0,0,canvas.width,canvas.height); fg.globalCompositeOperation = 'source-over'; fg.drawImage(video,0,0,canvas.width,canvas.height)
              fg.globalCompositeOperation = 'destination-in'; fg.drawImage(mask,0,0,canvas.width,canvas.height); fg.globalCompositeOperation = 'source-over'
              context.drawImage(foreground,0,0)
            })
            if (!output) { output = canvas.captureStream(15); setResult({source:stream,stream:output,loading:false,error:''}) }
            timer = setTimeout(draw,67)
          } catch { fail() }
        }
        function fail() {
          output?.getTracks().forEach(track => track.stop()); output = null
          if (active) setResult({source:stream,stream:null,loading:false,error:'Blur could not run. Your outgoing camera is paused; disable blur to use the normal camera.'})
        }
        draw()
      } catch {
        if (active) setResult({source:stream,stream:null,loading:false,error:'Could not load background blur. Your outgoing camera is paused; disable blur to use the normal camera.'})
      }
    }
    void initialize()
    return () => { active = false; clearTimeout(timer); output?.getTracks().forEach(track => track.stop()); video.pause(); video.srcObject = null; segmenter?.close() }
  }, [stream,enabled])
  return enabled && stream ? result.source === stream ? result : {stream:null,loading:true,error:''} : {stream:null,loading:false,error:''}
}
