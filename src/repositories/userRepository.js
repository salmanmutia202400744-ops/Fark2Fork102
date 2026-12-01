
const { query } = require("../config/database");

const publicFields = `
  id, first_name, last_name, email,
  phone, role, is_active, is_verified,
  created_at, to_jsonb(users)->>'avatar_url' AS avatar_url
`;

async function findByEmail(email) {
  const result = await query(
    "SELECT * FROM public.users WHERE email = $1",
    [email]
  );

  return result.rows[0] || null;
}

async function findById(id) {
  const result = await query(
    `SELECT ${publicFields}
     FROM public.users
     WHERE id = $1`,
    [id]
  );

  return result.rows[0] || null;
}

async function createUser(client, data) {
  const result = await client.query(
    `INSERT INTO public.users
      (first_name, last_name, email,
       password_hash, phone, role)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${publicFields}`,
    [
      data.first_name,
      data.last_name,
      data.email,
      data.password_hash,
      data.phone || null,
      data.account_type === "SELLER" ? "SELLER" : "CUSTOMER"
    ]
  );

  return result.rows[0];
}

async function updateProfile(id, data) {
  const result = await query(
    `UPDATE public.users SET first_name = $2, last_name = $3, phone = $4, avatar_url = $5, updated_at = NOW()
     WHERE id = $1 RETURNING ${publicFields}`,
    [id, data.first_name, data.last_name, data.phone || null, data.avatar_url || null]
  );
  return result.rows[0];
}

module.exports = {
  findByEmail,
  findById,
  createUser,
  updateProfile
};
