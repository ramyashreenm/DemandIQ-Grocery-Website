const express = require("express");
const cors = require("cors");
const pool = require("./db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const app = express();

app.use(cors());
app.use(express.json());

// Home route
app.get("/", (req, res) => {
    res.send("DemandIQ Backend is running!");
});

// Database test
app.get("/api/test-db", async (req, res) => {
    try {
        const [rows] = await pool.query("SELECT 1 AS connected");
        res.json({
            message: "Database connected successfully!",
            connected: rows[0].connected
        });
    } catch (error) {
        res.status(500).json({ error: "Database connection failed" });
    }
});

// User registration
app.post("/api/register", async (req, res) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            return res.status(400).json({
                message: "All fields are required"
            });
        }

        if (password.length < 8) {
            return res.status(400).json({
                message: "Password must be at least 8 characters"
            });
        }

        const [existing] = await pool.query(
            "SELECT id FROM users WHERE email = ?",
            [email]
        );

        if (existing.length > 0) {
            return res.status(409).json({
                message: "Email already registered"
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        await pool.query(
            "INSERT INTO users (name, email, password) VALUES (?, ?, ?)",
            [name, email, hashedPassword]
        );

        res.status(201).json({
            message: "Registration successful!"
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: "Registration failed" });
    }
});

// User login
app.post("/api/login", async (req, res) => {
    try {
        const { email, password } = req.body;

        const [users] = await pool.query(
            "SELECT * FROM users WHERE email = ?",
            [email]
        );

        if (users.length === 0) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        const user = users[0];

        const validPassword = await bcrypt.compare(
            password,
            user.password
        );

        if (!validPassword) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        const token = jwt.sign(
            { id: user.id, email: user.email },
            process.env.JWT_SECRET,
            { expiresIn: "1d" }
        );

        res.json({
            message: "Login successful!",
            token: token,
            name: user.name
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: "Login failed" });
    }
});
// Get all grocery products
app.get("/api/products", async (req, res) => {
    try {
        const [products] = await pool.query(
            "SELECT * FROM products ORDER BY id DESC"
        );
        res.json(products);
    } catch (error) {
        res.status(500).json({ message: "Could not fetch products" });
    }
});

// Add a grocery product
app.post("/api/products", async (req, res) => {
    try {
        const { name, category, price, stock } = req.body;

        if (!name || price == null || stock == null) {
            return res.status(400).json({
                message: "Name, price and stock are required"
            });
        }

        const [result] = await pool.query(
            "INSERT INTO products (name, category, price, stock) VALUES (?, ?, ?, ?)",
            [name, category || null, price, stock]
        );

        res.status(201).json({
            message: "Product saved successfully!",
            productId: result.insertId
        });
    } catch (error) {
        res.status(500).json({ message: "Could not save product" });
    }
});
// Get all demand plans
app.get("/api/demand-plans", async (req, res) => {
    try {
        const [plans] = await pool.query(`
            SELECT
                dp.*,
                p.name AS product_name,
                p.stock AS current_stock
            FROM demand_plans dp
            JOIN products p ON dp.product_id = p.id
            ORDER BY dp.id DESC
        `);

        res.json(plans);
    } catch (error) {
        res.status(500).json({
            message: "Could not fetch demand plans"
        });
    }
});
// Create and save a demand plan
app.post("/api/demand-plans", async (req, res) => {
    try {
        const {
            product_id,
            weekly_sales,
            demand_change,
            safety_stock
        } = req.body;

        if (
            !Number.isInteger(Number(product_id)) ||
            weekly_sales == null ||
            demand_change == null ||
            safety_stock == null ||
            !Number.isFinite(Number(weekly_sales)) ||
            !Number.isFinite(Number(demand_change)) ||
            !Number.isFinite(Number(safety_stock)) ||
            Number(weekly_sales) < 0 ||
            Number(safety_stock) < 0
        ) {
            return res.status(400).json({
                message: "Please enter valid demand plan details"
            });
        }

        const [products] = await pool.query(
            "SELECT stock FROM products WHERE id = ?",
            [product_id]
        );

        if (products.length === 0) {
            return res.status(404).json({
                message: "Product not found"
            });
        }

        const currentStock = Number(products[0].stock);

        const projectedDemand = Math.ceil(
            Number(weekly_sales) * (1 + Number(demand_change) / 100)
        );

        const buffer = Math.ceil(
            projectedDemand * Number(safety_stock) / 100
        );

        const suggestedOrder = Math.max(
            0,
            projectedDemand + buffer - currentStock
        );

        const [result] = await pool.query(
            `INSERT INTO demand_plans
            (product_id, weekly_sales, demand_change, safety_stock, suggested_order)
            VALUES (?, ?, ?, ?, ?)`,
            [
                product_id,
                weekly_sales,
                demand_change,
                safety_stock,
                suggestedOrder
            ]
        );

        res.status(201).json({
            message: "Demand plan saved successfully!",
            suggested_order: suggestedOrder,
            planId: result.insertId
        });

    } catch (error) {
        res.status(500).json({
            message: "Could not save demand plan"
        });
    }
});


// DemandIQ Conversational Built-in Assistant
app.post("/api/ai-assistant", async (req, res) => {
    try {
        const question = req.body.question;

        if (
            typeof question !== "string" ||
            !question.trim() ||
            question.length > 500
        ) {
            return res.status(400).json({
                message: "Please enter a valid question."
            });
        }

        const [products] = await pool.query(
            "SELECT name, category, price, stock FROM products"
        );

        if (products.length === 0) {
            return res.json({
                answer: "Your inventory is empty! Add some grocery products first 😊"
            });
        }

        const normalize = value => value
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .replace(/\s+/g, " ")
            .trim();

        const q = normalize(question);

        const singular = word =>
            word.endsWith("s") ? word.slice(0, -1) : word;

        const matches = products.filter(p => {
            const name = normalize(p.name);
            return q.includes(name) ||
                q.split(" ").some(word =>
                    singular(word) === singular(name)
                );
        });

        const lowest = Math.min(...products.map(p => Number(p.stock)));
        const highest = Math.max(...products.map(p => Number(p.stock)));

        const lowItems = products.filter(p => Number(p.stock) <= 10);
        const emptyItems = products.filter(p => Number(p.stock) === 0);

        let answer = "";

        // Greetings
        if (/^(hi|hello|hey|hii|heyy)$/.test(q)) {
            answer = "Hey! 😊 Welcome to DemandIQ. How can I help you with your groceries today?";
        }

        // Thanks
        else if (q.includes("thank")) {
            answer = "You're most welcome! 😊 I'm always ready to help with your grocery inventory.";
        }

        // Casual replies
        else if (/^(ok|okay|oh great|great|nice|awesome|cool)$/.test(q)) {
            answer = "Glad to hear that! 😊 Would you like me to check anything else?";
        }

        // Help
        else if (q.includes("help") || q.includes("what can you do")) {
            answer = "I can help you check grocery stock, prices, lowest-stock products, highest-stock products and demand planning. Just ask me naturally!";
        }

        // Lowest stock
        else if (
            q.includes("lowest stock") ||
            q.includes("least stock") ||
            q.includes("smallest stock") ||
            q.includes("minimum stock") ||
            q.includes("least amount")
        ) {
            const items = products.filter(p => Number(p.stock) === lowest);

            answer = "The product" + (items.length > 1 ? "s" : "") +
                " with the lowest stock " + (items.length > 1 ? "are " : "is ") +
                items.map(p => p.name + " (" + p.stock + " units)").join(", ") +
                ". Keep an eye on " + (items.length > 1 ? "these products" : "this product") + " when restocking!";
        }

        // Highest stock
       
else if (
    q.includes("highest stock") ||
    q.includes("most stock") ||
    q.includes("largest stock") ||
    q.includes("maximum stock")
) {
    const items = products.filter(p => Number(p.stock) === highest);
    answer = "The highest-stock product is: " +
        items.map(p => p.name + " (" + p.stock + " units)").join(", ");
}
else if (
    q.includes("prices") ||
    q.includes("show price") ||
    q.includes("price list") ||
    q.includes("cost of all")
) {
    answer = "Here are all your grocery prices:\n" +
        products.map(p => p.name + ": " + Number(p.price).toFixed(2)).join("\n");
}
else if (q.includes("out of stock") || q.includes("no stock")) {
    answer = emptyItems.length
        ? "These products are out of stock: " + emptyItems.map(p => p.name).join(", ")
        : "Good news! No products are out of stock.";
}
else if (q.includes("low stock") || q.includes("running low")) {
    answer = lowItems.length
        ? "These products have 10 or fewer units:\n" +
          lowItems.map(p => p.name + ": " + p.stock + " units").join("\n")
        : "Great! No products currently have 10 or fewer units.";
}
else if (
    q.includes("inventory") ||
    q.includes("all products") ||
    q.includes("grocery stock") ||
    q.includes("show stock")
) {
    answer = "Here is your current inventory:\n" +
        products.map(p => p.name + ": " + p.stock + " units | Price: " +
            Number(p.price).toFixed(2)).join("\n");
}
else if (matches.length > 0) {
    answer = matches.map(p =>
        p.name + " has " + p.stock + " units in stock and costs " +
        Number(p.price).toFixed(2) + "."
    ).join("\n");
}
else {
    answer = "I'm happy to help! 😊 Ask me about grocery stock, prices, lowest-stock products or your inventory.";
}

res.json({ answer });

} catch (error) {
    console.error("DemandIQ Assistant error:", error);
    res.status(500).json({
        message: "Could not retrieve inventory information."
    });
}
});

else if (
    q.includes("highest stock") ||
    q.includes("most stock") ||
    q.includes("largest stock") ||
    q.includes("maximum stock")
) {
    const items = products.filter(p => Number(p.stock) === highest);

    answer = "The product" + (items.length > 1 ? "s" : "") +
        " with the highest stock " + (items.length > 1 ? "are " : "is ") +
        items.map(p => p.name + " (" + p.stock + " units)").join(", ") + ".";
}

// All product prices
else if (
    q.includes("prices") ||
    q.includes("show price") ||
    q.includes("price list") ||
    q.includes("cost of all")
) {
    answer = "Here are all your grocery prices:\n" +
        products.map(p => p.name + ": " + Number(p.price).toFixed(2)).join("\n");
}

// Out of stock
else if (
    q.includes("out of stock") ||
    q.includes("no stock")
) {
    answer = emptyItems.length
        ? "These products are out of stock: " + emptyItems.map(p => p.name).join(", ")
        : "Good news! No products are out of stock.";
}

// Low stock
else if (q.includes("low stock") || q.includes("running low")) {
    answer = lowItems.length
        ? "These products have 10 or fewer units:\n" +
          lowItems.map(p => p.name + ": " + p.stock + " units").join("\n")
        : "Great! No products currently have 10 or fewer units.";
}

// Inventory
else if (
    q.includes("inventory") ||
    q.includes("all products") ||
    q.includes("grocery stock") ||
    q.includes("show stock")
) {
    answer = "Here is your current inventory:\n" +
        products.map(p =>
            p.name + ": " + p.stock + " units | Price: " +
            Number(p.price).toFixed(2)
        ).join("\n");
}

// Individual product
else if (matches.length > 0) {
    answer = matches.map(p =>
        p.name + " has " + p.stock +
        " units in stock and costs " +
        Number(p.price).toFixed(2) + "."
    ).join("\n");
}

// Other questions
else {
    answer = "I'm happy to help! 😊 You can ask me about grocery stock, prices, lowest-stock products, highest-stock products or your inventory.";
}

res.json({ answer });

} catch (error) {
    console.error("DemandIQ Assistant error:", error);
    res.status(500).json({
        message: "Could not retrieve inventory information."
    });
}
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(`DemandIQ server running on port ${PORT}`);
});
