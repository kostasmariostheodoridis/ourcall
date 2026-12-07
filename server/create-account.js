import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

import {
  countUsers,
  createUser,
  getUserForLogin,
} from './database.js'

import {
  hashPassword,
  validateAccountInput,
} from './auth.js'

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      'Run this command directly in an interactive terminal.',
    )
  }

  if (countUsers() >= 2) {
    throw new Error(
      'Both accounts already exist. No additional account was created.',
    )
  }

  let hideInput = false

  const terminalOutput = new Writable({
    write(chunk, encoding, callback) {
      if (!hideInput) {
        process.stdout.write(chunk, encoding)
      }

      callback()
    },
  })

  const reader = createInterface({
    input: process.stdin,
    output: terminalOutput,
    terminal: true,
    historySize: 0,
  })

  reader.on('SIGINT', () => {
    hideInput = false
    process.stdout.write('\nAccount creation cancelled.\n')
    reader.close()
    process.exit(130)
  })

  async function askPassword(label) {
    process.stdout.write(label)
    hideInput = true

    try {
      return await reader.question('')
    } finally {
      hideInput = false
      process.stdout.write('\n')
    }
  }

  try {
    console.log('\nOurCall — Create a private account')
    console.log('Passwords will not appear while you type.\n')

    const username = await reader.question('Username: ')
    const displayName = await reader.question('Display name: ')

    const password = await askPassword(
      'Password (12–128 characters): ',
    )

    const confirmation = await askPassword('Repeat password: ')

    if (password !== confirmation) {
      throw new Error(
        'Passwords do not match. Run the command again.',
      )
    }

    const account = validateAccountInput({
      username,
      displayName,
      password,
    })

    if (getUserForLogin(account.username)) {
      throw new Error(
        'This username already exists. Choose another username.',
      )
    }

    const passwordHash = await hashPassword(account.password)

    // Check again after the asynchronous password hashing.
    if (countUsers() >= 2) {
      throw new Error('Both accounts already exist.')
    }

    const user = createUser({
      username: account.username,
      displayName: account.displayName,
      passwordHash,
    })

    console.log('\nAccount created successfully.')
    console.log(`Username: ${user.username}`)
    console.log(`Display name: ${user.displayName}`)
    console.log('The password was not printed or saved as plain text.\n')
  } finally {
    reader.close()
    terminalOutput.destroy()
  }
}

main().catch((error) => {
  console.error(`\n${error.message}\n`)
  process.exitCode = 1
})